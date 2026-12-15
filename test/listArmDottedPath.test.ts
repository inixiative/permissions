import { describe, expect, test } from 'bun:test';
import type { FieldMap } from '@inixiative/field-map';
import { check as checkRule, DateOperator, Operator, toPrisma } from '@inixiative/json-rules';
import {
  createPermissions,
  lensesAtListItem,
  makeRebacAdmittedActors,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  type SchemaMap,
  validateActionRule,
  validateSchemaMap,
} from '../index';

const dbFieldMap: FieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
      },
    },
    Artifact: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
        artifactEffectivePermissions: {
          kind: 'object',
          type: 'ArtifactEffectivePermission',
          isList: true,
          annotations: {
            permissions: { down: ['artifactPermission', 'artifactPermission.granteeUser'] },
          },
        },
      },
    },
    ArtifactPermission: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
        role: { kind: 'scalar', type: 'String', isList: false },
        expiresAt: { kind: 'scalar', type: 'DateTime', isList: false },
        granteeUserId: { kind: 'scalar', type: 'String', isList: false },
        granteeUser: {
          kind: 'object',
          type: 'User',
          isList: false,
          fromFields: ['granteeUserId'],
          toFields: ['id'],
        },
      },
    },
    ArtifactEffectivePermission: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
        artifactId: { kind: 'scalar', type: 'String', isList: false },
        artifact: {
          kind: 'object',
          type: 'Artifact',
          isList: false,
          fromFields: ['artifactId'],
          toFields: ['id'],
        },
        artifactPermissionId: { kind: 'scalar', type: 'String', isList: false },
        artifactPermission: {
          kind: 'object',
          type: 'ArtifactPermission',
          isList: false,
          fromFields: ['artifactPermissionId'],
          toFields: ['id'],
        },
      },
    },
    FileVersion: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
        version: { kind: 'scalar', type: 'Int', isList: false },
        artifactId: { kind: 'scalar', type: 'String', isList: false },
        artifact: {
          kind: 'object',
          type: 'Artifact',
          isList: false,
          fromFields: ['artifactId'],
          toFields: ['id'],
        },
      },
    },
    Comment: {
      fields: {
        id: { kind: 'scalar', type: 'String', isList: false, isId: true },
        fileVersionId: { kind: 'scalar', type: 'String', isList: false },
        fileVersion: {
          kind: 'object',
          type: 'FileVersion',
          isList: false,
          fromFields: ['fileVersionId'],
          toFields: ['id'],
        },
      },
    },
  },
};

const actorFieldMap: FieldMap = {
  models: {
    Clock: {
      fields: {
        now: { kind: 'scalar', type: 'DateTime', isList: false },
      },
    },
  },
};

const grantNotExpired = {
  any: [
    {
      rule: {
        all: [
          { field: 'artifactPermission.id', operator: Operator.exists },
          { field: 'artifactPermission.expiresAt', operator: Operator.equals, value: null },
        ],
      },
    },
    {
      rule: {
        all: [
          { field: 'artifactPermission.expiresAt', operator: Operator.exists },
          {
            field: 'artifactPermission.expiresAt',
            dateOperator: DateOperator.after,
            path: 'actor:Clock.now',
          },
        ],
      },
    },
  ],
};

const schemaMap: SchemaMap = {
  fieldMaps: { db: dbFieldMap, actor: actorFieldMap },
  bridges: [
    {
      endpoints: [{ fieldMap: 'db' }, { fieldMap: 'actor', model: 'Clock' }],
      cardinality: 'oneToOne',
    },
  ],
  permissions: {
    'db:User': { actions: { act: null } },
    'db:Artifact': { actions: { read: null } },
    'db:ArtifactPermission': { actions: {} },
    'db:ArtifactEffectivePermission': { actions: {} },
    'db:FileVersion': {
      actions: {
        read: {
          any: [
            { rel: 'artifact', action: 'read' },
            {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                all: [
                  {
                    rule: {
                      field: 'artifactPermission.role',
                      operator: Operator.in,
                      value: ['read', 'operate', 'admin'],
                    },
                  },
                  grantNotExpired,
                  { rel: 'artifactPermission.granteeUser', action: 'act' },
                ],
              },
            },
          ],
        },
      },
    },
    'db:Comment': {
      actions: {
        read: {
          rel: 'fileVersion.artifact.artifactEffectivePermissions',
          arrayOperator: 'any',
          condition: {
            all: [
              {
                rule: {
                  field: 'artifactPermission.role',
                  operator: Operator.in,
                  value: ['read', 'operate', 'admin'],
                },
              },
              grantNotExpired,
              { rel: 'artifactPermission.granteeUser', action: 'act' },
            ],
          },
        },
      },
    },
  },
};

const makePermix = (userId: string) => {
  const permix = createPermissions();
  permix.setup([{ resource: 'db:User', id: userId, actions: { act: true } }]);
  return permix;
};

const NOW = new Date('2026-12-15T12:00:00Z');
const FUTURE = new Date('2026-12-20T00:00:00Z');
const PAST = new Date('2026-12-01T00:00:00Z');

describe('dotted ListCheck.rel prefixes across all rails', () => {
  test('validateSchemaMap accepts dotted list prefixes and lensesAtListItem resolves them', () => {
    expect(validateSchemaMap(schemaMap)).toEqual({ ok: true, errors: [], warnings: [] });

    const fvItem = lensesAtListItem(
      schemaMap,
      'db:FileVersion',
      'artifact.artifactEffectivePermissions',
    );
    expect(fvItem?.resource).toBe('db:ArtifactEffectivePermission');
    expect(fvItem?.rule).not.toBeNull();

    const commentItem = lensesAtListItem(
      schemaMap,
      'db:Comment',
      'fileVersion.artifact.artifactEffectivePermissions',
    );
    expect(commentItem?.resource).toBe('db:ArtifactEffectivePermission');
    expect(
      lensesAtListItem(schemaMap, 'db:FileVersion', 'missing.artifactEffectivePermissions'),
    ).toBeNull();
  });

  test('check, paths, admittedRecords (toPrisma), and admittedActors agree on single-hop and multi-hop dotted list prefixes', () => {
    const check = makeRebacCheck(schemaMap);
    const paths = makeRebacPaths(schemaMap);
    const admittedRecords = makeRebacAdmittedRecords(schemaMap);
    const admittedActors = makeRebacAdmittedActors(schemaMap);

    const activeGrant = {
      id: 'ep-1',
      artifactId: 'art-1',
      artifactPermissionId: 'ap-1',
      artifactPermission: {
        id: 'ap-1',
        role: 'read',
        expiresAt: FUTURE,
        granteeUserId: 'u-1',
        granteeUser: { id: 'u-1' },
      },
    };
    const expiredGrant = {
      id: 'ep-2',
      artifactId: 'art-1',
      artifactPermissionId: 'ap-2',
      artifactPermission: {
        id: 'ap-2',
        role: 'read',
        expiresAt: PAST,
        granteeUserId: 'u-2',
        granteeUser: { id: 'u-2' },
      },
    };
    const fileVersion = {
      id: 'fv-1',
      version: 3,
      artifactId: 'art-1',
      artifact: {
        id: 'art-1',
        artifactEffectivePermissions: [activeGrant, expiredGrant],
      },
    };
    const comment = {
      id: 'c-1',
      fileVersionId: 'fv-1',
      fileVersion,
    };
    const bridgeData = { 'actor:Clock': [{ now: NOW }] };

    // check + paths
    expect(
      check(
        makePermix('u-1'),
        { resource: 'db:FileVersion', record: fileVersion, bridgeData },
        'read',
      ),
    ).toBe(true);
    expect(
      check(
        makePermix('u-2'),
        { resource: 'db:FileVersion', record: fileVersion, bridgeData },
        'read',
      ),
    ).toBe(false);
    expect(
      check(makePermix('u-1'), { resource: 'db:Comment', record: comment, bridgeData }, 'read'),
    ).toBe(true);
    expect(
      paths(makePermix('u-1'), { resource: 'db:Comment', record: comment, bridgeData }, 'read')
        .length,
    ).toBeGreaterThan(0);

    // Missing parent / non-array denies cleanly
    expect(
      check(
        makePermix('u-1'),
        { resource: 'db:FileVersion', record: { id: 'fv-x', artifact: null }, bridgeData },
        'read',
      ),
    ).toBe(false);

    // admittedRecords compiles cleanly via toPrisma and matches check() for both single-hop and multi-hop dotted prefixes
    const fvCond = admittedRecords(
      makePermix('u-1'),
      { resource: 'db:FileVersion', bridgeData },
      'read',
    );
    expect(checkRule(fvCond, fileVersion)).toBe(true);
    const fvPlan = toPrisma(fvCond, { map: dbFieldMap, model: 'FileVersion' });
    expect(JSON.stringify(fvPlan)).toContain('"artifactEffectivePermissions":{"some"');

    const commentCond = admittedRecords(
      makePermix('u-1'),
      { resource: 'db:Comment', bridgeData },
      'read',
    );
    expect(checkRule(commentCond, comment)).toBe(true);
    const commentPlan = toPrisma(commentCond, { map: dbFieldMap, model: 'Comment' });
    expect(JSON.stringify(commentPlan)).toContain(
      '"fileVersion":{"artifact":{"artifactEffectivePermissions":{"some"',
    );

    // admittedActors reflects both the direct Comment grant and the grantee User grant
    const actors = admittedActors({ resource: 'db:Comment', record: comment, bridgeData }, 'read');
    expect(actors.requirement).toEqual({
      any: [
        { grant: { resource: 'db:Comment', action: 'read', id: 'c-1' } },
        { grant: { resource: 'db:User', action: 'act', id: 'u-1' } },
      ],
    });
  });

  test('refuses invalid prefix, undeclared list, and $$. outer-scope refs', () => {
    // $$. inside a list arm is refused by validateActionRule (scope_out_of_bounds)
    const outerRefResult = validateActionRule({
      rel: 'artifact.artifactEffectivePermissions',
      arrayOperator: 'any',
      condition: {
        rule: {
          all: [
            { field: 'artifactPermission.role', operator: Operator.exists },
            { field: 'artifactPermission.role', operator: Operator.equals, path: '$$.id' },
          ],
        },
      },
    });
    expect(outerRefResult.ok).toBe(false);
    expect(outerRefResult.errors).toContainEqual(
      expect.objectContaining({ code: 'scope_out_of_bounds' }),
    );

    // Invalid to-one prefix before list is refused by validateSchemaMap
    const badPrefix = validateSchemaMap({
      ...schemaMap,
      permissions: {
        ...schemaMap.permissions,
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'nope.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: { rule: { field: 'id', operator: Operator.exists } },
            },
          },
        },
      },
    });
    expect(badPrefix.ok).toBe(false);
    expect(badPrefix.errors).toContainEqual(expect.objectContaining({ code: 'relation' }));

    // Undeclared list after a valid to-one prefix is refused with code: 'down'
    const undeclaredList = validateSchemaMap({
      ...schemaMap,
      permissions: {
        ...schemaMap.permissions,
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.undeclaredList',
              arrayOperator: 'any',
              condition: { rule: { field: 'id', operator: Operator.exists } },
            },
          },
        },
      },
    });
    expect(undeclaredList.ok).toBe(false);
    expect(undeclaredList.errors).toContainEqual(expect.objectContaining({ code: 'down' }));
  });
});
