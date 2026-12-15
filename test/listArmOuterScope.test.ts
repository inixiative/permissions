import { describe, expect, test } from 'bun:test';
import { check as checkCondition, DateOperator, Operator, toPrisma } from '@inixiative/json-rules';
import {
  type ActionRule,
  createPermissions,
  lensesAtListItem,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  ReflectionRefusal,
  type Row,
  type SchemaMap,
  validateActionRule,
  validateSchemaMap,
} from '../index';
import { makeHydratorReadingEachRowThroughLoad } from './makeHydratorReadingEachRowThroughLoad';
import { actorMap, declaringSuppliedBridges, stringColumn } from './schemaMaps';

const idColumn = { kind: 'scalar', type: 'String', isList: false, isId: true } as const;
const intColumn = { kind: 'scalar', type: 'Int', isList: false } as const;
const dateColumn = { kind: 'scalar', type: 'DateTime', isList: false } as const;

const clockMap = {
  models: {
    Clock: { fields: { now: dateColumn } },
  },
};

const toOne = (type: string, fromField: string, relationName?: string) => ({
  kind: 'object' as const,
  type,
  isList: false,
  fromFields: [fromField],
  toFields: ['id'],
  ...(relationName ? { relationName } : {}),
});

const fileVersionFieldMap = {
  models: {
    User: { fields: { id: idColumn, name: stringColumn } },
    Artifact: {
      fields: {
        id: idColumn,
        ownerId: stringColumn,
        owner: toOne('User', 'ownerId'),
        minVersion: intColumn,
        effectiveReadAccess: stringColumn,
        artifactEffectivePermissions: {
          kind: 'object' as const,
          type: 'ArtifactEffectivePermission',
          isList: true,
          annotations: {
            permissions: {
              down: ['artifactPermission.granteeUser'],
            },
          },
        },
        undeclaredItems: {
          kind: 'object' as const,
          type: 'ArtifactEffectivePermission',
          isList: true,
        },
      },
    },
    ArtifactPermission: {
      fields: {
        id: idColumn,
        role: stringColumn,
        fromVersion: intColumn,
        maxVersion: intColumn,
        expiresAt: dateColumn,
        granteeUserId: stringColumn,
        granteeUser: toOne('User', 'granteeUserId'),
        extraUserId: stringColumn,
        extraUser: toOne('User', 'extraUserId'),
      },
    },
    ArtifactEffectivePermission: {
      fields: {
        id: idColumn,
        artifactId: stringColumn,
        artifact: toOne('Artifact', 'artifactId'),
        artifactPermissionId: stringColumn,
        artifactPermission: toOne('ArtifactPermission', 'artifactPermissionId'),
      },
    },
    FileVersion: {
      fields: {
        id: idColumn,
        version: intColumn,
        artifactId: stringColumn,
        artifact: toOne('Artifact', 'artifactId'),
        hiddenArtifactId: stringColumn,
        hiddenArtifact: {
          ...toOne('Artifact', 'hiddenArtifactId'),
          annotations: { permissions: { hydrate: false } },
        },
      },
    },
    Comment: {
      fields: {
        id: idColumn,
        fileVersionId: stringColumn,
        fileVersion: toOne('FileVersion', 'fileVersionId'),
      },
    },
  },
};

const grantCoversVersion: ActionRule = {
  rule: {
    all: [
      { field: 'artifactPermission.fromVersion', operator: Operator.exists },
      {
        field: 'artifactPermission.fromVersion',
        operator: Operator.lessThanEquals,
        path: '$$.version',
      },
    ],
  },
};

const grantNotExpired: ActionRule = {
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

const grantAdmits = (roles: string[]): ActionRule => ({
  all: [
    { rule: { field: 'artifactPermission.role', operator: Operator.in, value: roles } },
    grantNotExpired,
    { rel: 'artifactPermission.granteeUser', action: 'read' },
  ],
});

const makeSchemaMap = (permissions: SchemaMap['permissions']): SchemaMap =>
  declaringSuppliedBridges({
    permissions,
    fieldMaps: { db: fileVersionFieldMap },
    suppliedFieldMaps: {
      actor: { models: { ...actorMap.models, ...clockMap.models } },
    },
  });

const userPermissions = { actions: { read: null, operate: null } };
const artifactPermissions = {
  actions: {
    readAllVersions: {
      any: [
        { rel: 'owner', action: 'read' },
        { rule: { field: 'effectiveReadAccess', operator: Operator.equals, value: 'public' } },
      ],
    },
    read: {
      any: [
        'readAllVersions',
        {
          rel: 'artifactEffectivePermissions',
          arrayOperator: 'any' as const,
          condition: grantAdmits(['viewer', 'member', 'admin']),
        },
      ],
    },
  },
};
const fileVersionRead: ActionRule = {
  any: [
    { rel: 'artifact', action: 'readAllVersions' },
    {
      rel: 'artifact.artifactEffectivePermissions',
      arrayOperator: 'any',
      condition: {
        all: [grantAdmits(['viewer', 'member', 'admin']), grantCoversVersion],
      },
    },
  ],
};

const validFileVersionPermissions: SchemaMap['permissions'] = {
  'db:User': userPermissions,
  'db:Artifact': artifactPermissions,
  'db:FileVersion': {
    actions: {
      read: fileVersionRead,
      operate: {
        any: [
          { rel: 'artifact.owner', action: 'operate' },
          {
            rel: 'artifact.artifactEffectivePermissions',
            arrayOperator: 'any',
            condition: {
              all: [grantAdmits(['member', 'admin']), grantCoversVersion],
            },
          },
        ],
      },
    },
  },
  'db:Comment': {
    actions: {
      read: { rel: 'fileVersion', action: 'read' },
    },
  },
};

const now = new Date('2026-12-15T12:00:00Z');
const future = new Date('2026-12-20T12:00:00Z');
const past = new Date('2026-12-01T12:00:00Z');

const clockData = { 'actor:Clock': [{ now }] };

const userWith = async (userId: string) => {
  const permix = createPermissions();
  await permix.setup([{ resource: 'db:User', id: userId, actions: { read: true, operate: true } }]);
  return permix;
};

describe('dotted ListCheck.rel and lexical $$. outer scope', () => {
  const schemaMap = makeSchemaMap(validFileVersionPermissions);
  const check = makeRebacCheck(schemaMap);
  const paths = makeRebacPaths(schemaMap);
  const admitted = makeRebacAdmittedRecords(schemaMap);

  const makeVersion = (version: number, grants: Row[], readAccess = 'private'): Row => ({
    id: `fv-${version}`,
    version,
    artifactId: 'art-1',
    artifact: {
      id: 'art-1',
      ownerId: 'u-owner',
      owner: { id: 'u-owner', name: 'Owner' },
      minVersion: 2,
      effectiveReadAccess: readAccess,
      artifactEffectivePermissions: grants,
    },
  });

  const grant = (
    id: string,
    userId: string,
    role: string,
    fromVersion: number,
    expiresAt: Date | null = null,
  ): Row => ({
    id: `aep-${id}`,
    artifactId: 'art-1',
    artifactPermissionId: `ap-${id}`,
    artifactPermission: {
      id: `ap-${id}`,
      role,
      fromVersion,
      maxVersion: 10,
      expiresAt,
      granteeUserId: userId,
      granteeUser: { id: userId, name: userId },
    },
  });

  test('schema validates cleanly with validateSchemaMap and lensesAtListItem', () => {
    expect(validateSchemaMap(schemaMap)).toEqual({ ok: true, errors: [], warnings: [] });
    const item = lensesAtListItem(
      schemaMap,
      'db:FileVersion',
      'artifact.artifactEffectivePermissions',
    );
    expect(item?.resource).toBe('db:ArtifactEffectivePermission');
    expect(item?.under?.outer).toEqual({
      resource: 'db:FileVersion',
      toOnePrefix: ['artifact'],
      listField: 'artifactEffectivePermissions',
    });
    expect(lensesAtListItem(schemaMap, 'db:FileVersion', 'artifact.undeclaredItems')).toBeNull();
    expect(
      lensesAtListItem(schemaMap, 'db:FileVersion', 'hiddenArtifact.artifactEffectivePermissions'),
    ).toBeNull();
  });

  test('correlated existential: overlapping grants never mix grantee from one with fromVersion from another', async () => {
    const bob = await userWith('u-bob');
    const owner = await userWith('u-owner');
    const outsider = await userWith('u-out');
    const grants = [
      grant('alice', 'u-alice', 'viewer', 1, null),
      grant('bob-expired', 'u-bob', 'admin', 1, past),
      grant('bob-viewer', 'u-bob', 'viewer', 3, future),
      grant('bob-member', 'u-bob', 'member', 5, null),
    ];

    const v1 = makeVersion(1, grants);
    const v2 = makeVersion(2, grants);
    const v3 = makeVersion(3, grants);
    const v5 = makeVersion(5, grants);

    // Bob cannot piggyback on Alice's fromVersion: 1 or his own expired fromVersion: 1 grant
    expect(
      check(bob, { resource: 'db:FileVersion', record: v1, bridgeData: clockData }, 'read'),
    ).toBe(false);
    expect(
      check(bob, { resource: 'db:FileVersion', record: v2, bridgeData: clockData }, 'read'),
    ).toBe(false);
    // Bob's live viewer grant starts at v3; live member (operate) grant starts at v5
    expect(
      check(bob, { resource: 'db:FileVersion', record: v3, bridgeData: clockData }, 'read'),
    ).toBe(true);
    expect(
      check(bob, { resource: 'db:FileVersion', record: v3, bridgeData: clockData }, 'operate'),
    ).toBe(false);
    expect(
      check(bob, { resource: 'db:FileVersion', record: v5, bridgeData: clockData }, 'read'),
    ).toBe(true);
    expect(
      check(bob, { resource: 'db:FileVersion', record: v5, bridgeData: clockData }, 'operate'),
    ).toBe(true);

    // Owner and public access admit all versions from v1 via readAllVersions
    expect(
      check(owner, { resource: 'db:FileVersion', record: v1, bridgeData: clockData }, 'read'),
    ).toBe(true);
    expect(
      check(
        outsider,
        {
          resource: 'db:FileVersion',
          record: makeVersion(1, grants, 'public'),
          bridgeData: clockData,
        },
        'read',
      ),
    ).toBe(true);
    expect(
      check(outsider, { resource: 'db:FileVersion', record: v5, bridgeData: clockData }, 'read'),
    ).toBe(false);

    // makeRebacPaths agrees on every case
    expect(
      paths(bob, { resource: 'db:FileVersion', record: v2, bridgeData: clockData }, 'read'),
    ).toEqual([]);
    expect(
      paths(bob, { resource: 'db:FileVersion', record: v3, bridgeData: clockData }, 'read'),
    ).toEqual([[]]);
  });

  test('fails closed when intermediate to-one row or list is missing', async () => {
    const bob = await userWith('u-bob');
    expect(
      check(
        bob,
        { resource: 'db:FileVersion', record: { id: 'fv-1', version: 5 }, bridgeData: clockData },
        'read',
      ),
    ).toBe(false);
    expect(
      check(
        bob,
        {
          resource: 'db:FileVersion',
          record: {
            id: 'fv-1',
            version: 5,
            artifact: { id: 'art-1', effectiveReadAccess: 'private' },
          },
          bridgeData: clockData,
        },
        'read',
      ),
    ).toBe(false);
  });

  test('works end-to-end with makeHydrator loading FileVersion -> artifact -> artifactEffectivePermissions', async () => {
    const fv2 = { id: 'fv-2', version: 2, artifactId: 'art-1' };
    const fv3 = { id: 'fv-3', version: 3, artifactId: 'art-1' };
    const store: Record<string, Row[]> = {
      'db:User': [
        { id: 'u-owner', name: 'Owner' },
        { id: 'u-bob', name: 'Bob' },
      ],
      'db:Artifact': [
        {
          id: 'art-1',
          ownerId: 'u-owner',
          minVersion: 1,
          effectiveReadAccess: 'private',
        },
      ],
      'db:ArtifactPermission': [
        {
          id: 'ap-bob',
          role: 'viewer',
          fromVersion: 3,
          maxVersion: 10,
          expiresAt: null,
          granteeUserId: 'u-bob',
        },
      ],
      'db:ArtifactEffectivePermission': [
        { id: 'aep-bob', artifactId: 'art-1', artifactPermissionId: 'ap-bob' },
      ],
      'db:FileVersion': [fv2, fv3],
    };
    const match = (row: Row, where: Row) => Object.entries(where).every(([k, v]) => row[k] === v);
    const hydrate = makeHydratorReadingEachRowThroughLoad({
      schemaMap,
      load: async (resource, where) => (store[resource] ?? []).find((r) => match(r, where)) ?? null,
      loadItems: async (resource, where) => (store[resource] ?? []).filter((r) => match(r, where)),
    });
    const bob = await userWith('u-bob');
    const h2 = await hydrate('db:FileVersion', fv2);
    const h3 = await hydrate('db:FileVersion', fv3);
    expect(
      check(bob, { resource: 'db:FileVersion', record: h2, bridgeData: clockData }, 'read'),
    ).toBe(false);
    expect(
      check(bob, { resource: 'db:FileVersion', record: h3, bridgeData: clockData }, 'read'),
    ).toBe(true);
  });

  test('multi-hop to-one prefix (Comment -> fileVersion.artifact.artifactEffectivePermissions) and $$. on LHS and outer to-one path', async () => {
    const multiHopMap = makeSchemaMap({
      'db:User': userPermissions,
      'db:Comment': {
        actions: {
          read: {
            rel: 'fileVersion.artifact.artifactEffectivePermissions',
            arrayOperator: 'any',
            condition: {
              all: [
                { rel: 'artifactPermission.granteeUser', action: 'read' },
                {
                  rule: {
                    all: [
                      { field: '$$.fileVersion.version', operator: Operator.exists },
                      {
                        field: '$$.fileVersion.version',
                        operator: Operator.greaterThanEquals,
                        path: 'artifactPermission.fromVersion',
                      },
                      // bare path STILL targets the list item (artifactPermission.maxVersion), not the outer row
                      { field: 'artifactPermission.fromVersion', operator: Operator.exists },
                      {
                        field: 'artifactPermission.fromVersion',
                        operator: Operator.lessThanEquals,
                        path: 'artifactPermission.maxVersion',
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    });
    expect(validateSchemaMap(multiHopMap)).toEqual({ ok: true, errors: [], warnings: [] });
    const checkComment = makeRebacCheck(multiHopMap);
    const bob = await userWith('u-bob');
    const c2 = { id: 'c-2', fileVersion: makeVersion(2, [grant('bob', 'u-bob', 'viewer', 3)]) };
    const c3 = { id: 'c-3', fileVersion: makeVersion(3, [grant('bob', 'u-bob', 'viewer', 3)]) };
    const cBadRange = {
      id: 'c-bad',
      fileVersion: makeVersion(15, [
        {
          ...grant('bob', 'u-bob', 'viewer', 12),
          artifactPermission: {
            ...(grant('bob', 'u-bob', 'viewer', 12).artifactPermission as Row),
            fromVersion: 12,
            maxVersion: 10,
          },
        },
      ]),
    };
    expect(checkComment(bob, { resource: 'db:Comment', record: c2 }, 'read')).toBe(false);
    expect(checkComment(bob, { resource: 'db:Comment', record: c3 }, 'read')).toBe(true);
    expect(checkComment(bob, { resource: 'db:Comment', record: cBadRange }, 'read')).toBe(false);
  });

  test('single-segment list arm can also reference $$. on the crossing row', async () => {
    const singleSegMap = makeSchemaMap({
      'db:User': userPermissions,
      'db:Artifact': {
        actions: {
          readAtMin: {
            rel: 'artifactEffectivePermissions',
            arrayOperator: 'any',
            condition: {
              all: [
                { rel: 'artifactPermission.granteeUser', action: 'read' },
                {
                  rule: {
                    all: [
                      { field: 'artifactPermission.fromVersion', operator: Operator.exists },
                      {
                        field: 'artifactPermission.fromVersion',
                        operator: Operator.lessThanEquals,
                        path: '$$.minVersion',
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    });
    expect(validateSchemaMap(singleSegMap)).toEqual({ ok: true, errors: [], warnings: [] });
    const checkArt = makeRebacCheck(singleSegMap);
    const bob = await userWith('u-bob');
    const aDeny = {
      id: 'art-1',
      minVersion: 2,
      artifactEffectivePermissions: [grant('bob', 'u-bob', 'viewer', 3)],
    };
    const aAllow = {
      id: 'art-1',
      minVersion: 3,
      artifactEffectivePermissions: [grant('bob', 'u-bob', 'viewer', 3)],
    };
    expect(checkArt(bob, { resource: 'db:Artifact', record: aDeny }, 'readAtMin')).toBe(false);
    expect(checkArt(bob, { resource: 'db:Artifact', record: aAllow }, 'readAtMin')).toBe(true);
  });

  test('non-plain intermediate to-one row (class instance) preserves strict per-item correlation', async () => {
    const bob = await userWith('u-bob');
    class ArtifactRow {
      id = 'art-1';
      ownerId = 'u-owner';
      owner = { id: 'u-owner', name: 'Owner' };
      minVersion = 2;
      effectiveReadAccess = 'private';
      artifactEffectivePermissions: Row[];
      constructor(grants: Row[]) {
        this.artifactEffectivePermissions = grants;
      }
    }
    const grants = [
      grant('alice', 'u-alice', 'viewer', 1, null),
      grant('bob', 'u-bob', 'viewer', 5, null),
    ];
    const v2 = { id: 'fv-2', version: 2, artifactId: 'art-1', artifact: new ArtifactRow(grants) };
    const v5 = { id: 'fv-5', version: 5, artifactId: 'art-1', artifact: new ArtifactRow(grants) };
    expect(
      check(bob, { resource: 'db:FileVersion', record: v2, bridgeData: clockData }, 'read'),
    ).toBe(false);
    expect(
      check(bob, { resource: 'db:FileVersion', record: v5, bridgeData: clockData }, 'read'),
    ).toBe(true);
  });

  test('makeRebacAdmittedRecords compiles dotted ListCheck.rel without $$. via toPrisma, and refuses $$. cleanly with ReflectionRefusal', async () => {
    const bob = await userWith('u-bob');

    // Dotted list prefix WITHOUT $$. reflects cleanly and compiles via toPrisma
    const noOuterMap = makeSchemaMap({
      'db:User': userPermissions,
      'db:FileVersion': {
        actions: {
          readAnyVersion: {
            rel: 'artifact.artifactEffectivePermissions',
            arrayOperator: 'any',
            condition: grantAdmits(['viewer']),
          },
        },
      },
    });
    const noOuterAdmitted = makeRebacAdmittedRecords(noOuterMap);
    const noOuterCheck = makeRebacCheck(noOuterMap);
    const cond = noOuterAdmitted(
      bob,
      { resource: 'db:FileVersion', bridgeData: clockData },
      'readAnyVersion',
    );
    expect(() => toPrisma(cond)).not.toThrow();
    const grants = [
      grant('alice', 'u-alice', 'viewer', 1, null),
      grant('bob', 'u-bob', 'viewer', 5, future),
    ];
    for (const row of [
      makeVersion(1, grants),
      makeVersion(1, [grant('alice', 'u-alice', 'viewer', 1, null)]),
      { id: 'fv-no-art', version: 5 },
    ]) {
      expect(checkCondition(cond, row) === true).toBe(
        noOuterCheck(
          bob,
          { resource: 'db:FileVersion', record: row, bridgeData: clockData },
          'readAnyVersion',
        ),
      );
    }

    // List arms using $$. fail closed with ReflectionRefusal('unsupported_condition') (both direct and via { rel })
    for (const resource of ['db:FileVersion', 'db:Comment'] as const) {
      try {
        admitted(bob, { resource, bridgeData: clockData }, 'read');
        throw new Error('expected ReflectionRefusal');
      } catch (error) {
        expect(error).toBeInstanceOf(ReflectionRefusal);
        expect((error as ReflectionRefusal).code).toBe('unsupported_condition');
      }
    }

    // Supplied field compared against $$. also throws ReflectionRefusal (not raw Scope ref error)
    const suppliedVsOuterMap = makeSchemaMap({
      'db:User': userPermissions,
      'db:FileVersion': {
        actions: {
          read: {
            rel: 'artifact.artifactEffectivePermissions',
            arrayOperator: 'any',
            condition: {
              rule: {
                all: [
                  { field: 'actor:User.id', operator: Operator.exists },
                  { field: 'actor:User.id', operator: Operator.equals, path: '$$.artifactId' },
                ],
              },
            },
          },
        },
      },
    });
    const reflectSupplied = makeRebacAdmittedRecords(suppliedVsOuterMap);
    expect(() =>
      reflectSupplied(
        bob,
        { resource: 'db:FileVersion', bridgeData: { 'actor:User': [{ id: 'art-1' }] } },
        'read',
      ),
    ).toThrow(ReflectionRefusal);
  });
});

describe('validation and security boundaries for dotted ListCheck.rel and $$.', () => {
  test('validateActionRule: depth 2 allowed only inside record list arms, depth 3 refused, positivity still enforced', () => {
    const listWithOuter: ActionRule = {
      rel: 'artifact.artifactEffectivePermissions',
      arrayOperator: 'any',
      condition: grantCoversVersion,
    };
    expect(validateActionRule(listWithOuter).ok).toBe(true);

    // $$. outside a list arm is refused
    expect(validateActionRule(grantCoversVersion).errors).toEqual([
      expect.objectContaining({ code: 'scope_out_of_bounds' }),
    ]);

    // $$$. (depth 3) inside a list arm is refused
    const tooDeep: ActionRule = {
      rel: 'artifact.artifactEffectivePermissions',
      arrayOperator: 'any',
      condition: {
        rule: {
          all: [
            { field: 'artifactPermission.fromVersion', operator: Operator.exists },
            {
              field: 'artifactPermission.fromVersion',
              operator: Operator.lessThanEquals,
              path: '$$$.version',
            },
          ],
        },
      },
    };
    expect(validateActionRule(tooDeep).errors).toEqual([
      expect.objectContaining({ code: 'scope_out_of_bounds' }),
    ]);

    // Positivity (matchWithoutExists) still enforced on $$. comparisons
    const noExists: ActionRule = {
      rel: 'artifact.artifactEffectivePermissions',
      arrayOperator: 'any',
      condition: {
        rule: {
          field: 'artifactPermission.fromVersion',
          operator: Operator.lessThanEquals,
          path: '$$.version',
        },
      },
    };
    expect(validateActionRule(noExists).errors).toEqual([
      expect.objectContaining({ path: '$.condition.rule', code: 'matchWithoutExists' }),
    ]);

    // Cross-scope positivity: exists / rowKey in one scope MUST NOT satisfy match or null check in the other
    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: 'version', operator: Operator.exists },
              { field: '$$.version', operator: Operator.equals, path: 'maxVersion' },
            ],
          },
        },
      }).errors,
    ).toEqual([
      expect.objectContaining({
        code: 'matchWithoutExists',
        message: expect.stringMatching(/`\$\$\.version`/),
      }),
    ]);

    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: '$$.version', operator: Operator.exists },
              { field: 'version', operator: Operator.equals, path: 'maxVersion' },
            ],
          },
        },
      }).errors,
    ).toEqual([expect.objectContaining({ code: 'matchWithoutExists' })]);

    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: 'id', operator: Operator.exists },
              { field: '$$.version', operator: Operator.equals, value: null },
            ],
          },
        },
      }).errors,
    ).toEqual([
      expect.objectContaining({
        code: 'nullCheckWithoutRowKey',
        message: expect.stringMatching(/`\$\$\.version`/),
      }),
    ]);

    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: 'artifactPermission.id', operator: Operator.exists },
              { field: '$$.artifactPermission.expiresAt', operator: Operator.equals, value: null },
            ],
          },
        },
      }).errors,
    ).toEqual([expect.objectContaining({ code: 'nullCheckWithoutRowKey' })]);

    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: '$$.id', operator: Operator.exists },
              { field: 'version', operator: Operator.equals, value: null },
            ],
          },
        },
      }).errors,
    ).toEqual([expect.objectContaining({ code: 'nullCheckWithoutRowKey' })]);

    // Same-scope outer exists / rowKey DOES pass
    expect(
      validateActionRule({
        rel: 'artifact.artifactEffectivePermissions',
        arrayOperator: 'any',
        condition: {
          rule: {
            all: [
              { field: '$$.id', operator: Operator.exists },
              { field: '$$.version', operator: Operator.equals, value: null },
            ],
          },
        },
      }).ok,
    ).toBe(true);

    // Supplied list arm still refuses $$.
    const suppliedOuter: ActionRule = {
      rel: 'actor:User.groups',
      arrayOperator: 'any',
      condition: {
        rule: {
          all: [
            { field: 'name', operator: Operator.exists },
            { field: 'name', operator: Operator.equals, path: '$$.name' },
          ],
        },
      },
    };
    expect(validateActionRule(suppliedOuter).errors).toEqual([
      expect.objectContaining({ code: 'scope_out_of_bounds' }),
    ]);
  });

  test('validateSchemaMap refuses invalid to-one prefix, undeclared list, missing outer field, outer list re-entry, outer supplied ref, outer relation ref, and $$. across action boundaries', () => {
    const errorsFor = (permissions: SchemaMap['permissions']) =>
      validateSchemaMap(makeSchemaMap(permissions)).errors;

    // hydrate: false prefix
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'hiddenArtifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: true,
            },
          },
        },
      }),
    ).toEqual([expect.objectContaining({ code: 'relation' })]);

    // Undeclared list after valid prefix
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: { rel: 'artifact.undeclaredItems', arrayOperator: 'any', condition: true },
          },
        },
      }),
    ).toEqual([expect.objectContaining({ code: 'down' })]);

    // Missing field on outer record
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                rule: {
                  all: [
                    { field: 'artifactPermission.fromVersion', operator: Operator.exists },
                    {
                      field: 'artifactPermission.fromVersion',
                      operator: Operator.lessThanEquals,
                      path: '$$.doesNotExist',
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    ).toEqual([
      expect.objectContaining({ code: 'lens', message: expect.stringMatching(/doesNotExist/) }),
    ]);

    // Re-entering the list via $$. is refused
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                rule: {
                  field: '$$.artifact.artifactEffectivePermissions',
                  operator: Operator.exists,
                },
              },
            },
          },
        },
      }),
    ).toEqual([
      expect.objectContaining({ code: 'lens', message: expect.stringMatching(/is a list/) }),
    ]);

    // Supplied model through $$. is refused with accurate message (not `where` message)
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                rule: {
                  all: [
                    { field: 'artifactPermission.expiresAt', operator: Operator.exists },
                    {
                      field: 'artifactPermission.expiresAt',
                      dateOperator: DateOperator.after,
                      path: '$$.actor:Clock.now',
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    ).toEqual([
      expect.objectContaining({
        code: 'lens',
        message: expect.stringMatching(/supplied rows are read on the item without `\$\$\.`/),
      }),
    ]);

    // Relation as value ref via $$. is refused
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                rule: {
                  all: [
                    { field: 'artifactPermission.fromVersion', operator: Operator.exists },
                    {
                      field: 'artifactPermission.fromVersion',
                      operator: Operator.equals,
                      path: '$$.artifact',
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    ).toEqual([
      expect.objectContaining({ code: 'lens', message: expect.stringMatching(/not a relation/) }),
    ]);

    // Undeclared down path on item beside valid $$.version still reports code: 'down'
    expect(
      errorsFor({
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: {
                rule: {
                  all: [
                    { field: 'artifactPermission.extraUser.id', operator: Operator.exists },
                    { field: 'artifactPermission.fromVersion', operator: Operator.exists },
                    {
                      field: 'artifactPermission.fromVersion',
                      operator: Operator.lessThanEquals,
                      path: '$$.version',
                    },
                  ],
                },
              },
            },
          },
        },
      }),
    ).toEqual([expect.objectContaining({ code: 'down' })]);

    // Lexical boundary: named action on item cannot use $$.
    expect(
      errorsFor({
        'db:ArtifactEffectivePermission': {
          actions: {
            checkOuter: grantCoversVersion,
          },
        },
        'db:FileVersion': {
          actions: {
            read: {
              rel: 'artifact.artifactEffectivePermissions',
              arrayOperator: 'any',
              condition: 'checkOuter',
            },
          },
        },
      }),
    ).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'scope_out_of_bounds' })]));
  });
});
