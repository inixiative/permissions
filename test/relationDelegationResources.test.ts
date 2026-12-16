import { describe, expect, it } from 'bun:test';
import { Operator } from '@inixiative/json-rules';
import {
  createPermissions,
  makeRebacAdmittedRecords,
  relationDelegationResources,
  type SchemaMap,
} from '../index';
import { declaringSuppliedBridges, mapOf, mapWith } from './schemaMaps';

const sorted = (resources: ReadonlySet<string>): string[] => [...resources].sort();

describe('relationDelegationResources', () => {
  const baseMap = mapWith(
    mapOf(
      {
        'db:Organization': {},
        'db:Space': { organization: 'db:Organization' },
        'db:User': {},
        'db:Project': { organization: 'db:Organization', space: 'db:Space', user: 'db:User' },
        'db:ProjectIntegration': { project: 'db:Project' },
        'db:Artifact': { organization: 'db:Organization', space: 'db:Space' },
        'db:ArtifactPermission': {
          granteeOrganization: 'db:Organization',
          granteeSpace: 'db:Space',
          granteeUser: 'db:User',
        },
        'db:ArtifactEffectivePermission': {
          artifact: 'db:Artifact',
          artifactPermission: 'db:ArtifactPermission',
        },
        'db:Folder': { parent: 'db:Folder', organization: 'db:Organization' },
      },
      {},
      {
        'db:Artifact': {
          artifactEffectivePermissions: {
            item: 'db:ArtifactEffectivePermission',
            down: [
              'artifactPermission.granteeOrganization',
              'artifactPermission.granteeSpace.organization',
              'artifactPermission.granteeUser',
            ],
          },
        },
      },
    ),
    {
      permissions: {
        'db:Organization': {
          actions: {
            own: null,
            manage: 'own',
            read: 'manage',
            delete: 'own',
          },
        },
        'db:Space': {
          actions: {
            own: { rel: 'organization', action: 'own' },
            read: 'own',
          },
        },
        'db:User': {
          actions: {
            own: null,
            read: 'own',
          },
        },
        'db:Project': {
          actions: {
            own: {
              any: [
                { rel: 'organization', action: 'own' },
                { rel: 'user', action: 'own' },
              ],
            },
            read: { any: ['own', { rel: 'space', action: 'read' }] },
            delete: { rel: 'organization', action: 'own' },
          },
        },
        'db:ProjectIntegration': {
          actions: {
            read: { rel: 'project', action: 'read' },
          },
        },
        'db:Artifact': {
          actions: {
            own: { rel: 'organization', action: 'own' },
            read: {
              any: [
                'own',
                {
                  rel: 'artifactEffectivePermissions',
                  arrayOperator: 'any',
                  condition: {
                    any: [
                      { rel: 'artifactPermission.granteeOrganization', action: 'read' },
                      { rel: 'artifactPermission.granteeSpace', action: 'read' },
                      { rel: 'artifactPermission.granteeUser', action: 'read' },
                    ],
                  },
                },
              ],
            },
          },
        },
        'db:ArtifactEffectivePermission': {
          actions: {},
        },
        'db:Folder': {
          actions: {
            read: {
              any: [
                { rel: 'organization', action: 'read' },
                { rel: 'parent', action: 'read' },
              ],
            },
          },
        },
      },
    },
  );

  it('follows same-resource delegations and to-one relation hops for a single action', () => {
    const projectRead = relationDelegationResources(baseMap, 'db:Project', 'read');
    // Direct `.has(...)` with another resource literal verifies the return type stays `ReadonlySet<string>`.
    expect(projectRead.has('db:Organization')).toBe(true);
    expect(sorted(projectRead)).toEqual(['db:Organization', 'db:Project', 'db:Space', 'db:User']);
    // Narrowing to `delete` omits `db:Space` and `db:User`, which `delete` never touches.
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', 'delete'))).toEqual([
      'db:Organization',
      'db:Project',
    ]);
  });

  it('walks every declared action on the resource when actionOrRule is omitted', () => {
    expect(sorted(relationDelegationResources(baseMap, 'db:Project'))).toEqual([
      'db:Organization',
      'db:Project',
      'db:Space',
      'db:User',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Organization'))).toEqual([
      'db:Organization',
    ]);
  });

  it('walks declared ListCheck arms and resolves condition hops from the list item model', () => {
    // `artifactPermission` is only traversed as a dotted hop toward `grantee*` — never evaluated
    // for an action itself — while `ArtifactEffectivePermission`, `Space`, `Organization`, and
    // `User` are all evaluated.
    expect(sorted(relationDelegationResources(baseMap, 'db:Artifact', 'read'))).toEqual([
      'db:Artifact',
      'db:ArtifactEffectivePermission',
      'db:Organization',
      'db:Space',
      'db:User',
    ]);
  });

  it('follows to-one-prefixed declared list arms (e.g. artifact.artifactEffectivePermissions)', () => {
    const placementMap = mapWith(
      mapOf(
        {
          'db:Organization': {},
          'db:Space': { organization: 'db:Organization' },
          'db:Artifact': { organization: 'db:Organization' },
          'db:ArtifactPermission': { granteeSpace: 'db:Space' },
          'db:ArtifactEffectivePermission': {
            artifact: 'db:Artifact',
            artifactPermission: 'db:ArtifactPermission',
          },
          'db:ArtifactPlacement': { artifact: 'db:Artifact' },
        },
        {},
        {
          'db:Artifact': {
            artifactEffectivePermissions: {
              item: 'db:ArtifactEffectivePermission',
              down: ['artifactPermission.granteeSpace.organization'],
            },
          },
        },
      ),
      {
        permissions: {
          'db:Organization': { actions: { read: null } },
          'db:Space': { actions: { read: { rel: 'organization', action: 'read' } } },
          'db:Artifact': { actions: { read: { rel: 'organization', action: 'read' } } },
          'db:ArtifactEffectivePermission': { actions: {} },
          'db:ArtifactPlacement': {
            actions: {
              read: {
                rel: 'artifact.artifactEffectivePermissions',
                arrayOperator: 'any',
                condition: { rel: 'artifactPermission.granteeSpace', action: 'read' },
              },
            },
          },
        },
      },
    );

    expect(
      sorted(relationDelegationResources(placementMap, 'db:ArtifactPlacement', 'read')),
    ).toEqual([
      'db:ArtifactEffectivePermission',
      'db:ArtifactPlacement',
      'db:Organization',
      'db:Space',
    ]);
  });

  it('follows inline ActionRule objects (composite all/any, rel, and terminal booleans/null)', () => {
    expect(
      sorted(
        relationDelegationResources(baseMap, 'db:Organization', {
          all: ['read', { rel: 'nonexistent', action: 'read' }],
        }),
      ),
    ).toEqual(['db:Organization']);

    expect(
      sorted(
        relationDelegationResources(baseMap, 'db:ProjectIntegration', {
          all: ['read', { rel: 'project', action: 'delete' }],
        }),
      ),
    ).toEqual(['db:Organization', 'db:Project', 'db:ProjectIntegration', 'db:Space', 'db:User']);

    expect(sorted(relationDelegationResources(baseMap, 'db:Project', true))).toEqual([
      'db:Project',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', false))).toEqual([
      'db:Project',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', null))).toEqual([
      'db:Project',
    ]);
  });

  it('crosses joined bridges into far resources and ignores supplied list arms', () => {
    const bridgedMap: SchemaMap = declaringSuppliedBridges({
      fieldMaps: {
        db: {
          models: {
            Project: {
              fields: {
                id: { kind: 'scalar', type: 'String', isList: false },
                accountId: { kind: 'scalar', type: 'String', isList: false },
              },
            },
          },
          enums: {},
        },
        crm: {
          models: {
            Account: {
              fields: {
                id: { kind: 'scalar', type: 'String', isList: false },
                ownerId: { kind: 'scalar', type: 'String', isList: false },
              },
            },
          },
          enums: {},
        },
      },
      suppliedFieldMaps: {
        actor: {
          models: {
            Role: {
              fields: { name: { kind: 'scalar', type: 'String', isList: false } },
            },
          },
          enums: {},
        },
      },
      bridges: [
        {
          endpoints: [
            { fieldMap: 'crm', model: 'Account', on: 'id' },
            { fieldMap: 'db', model: 'Project', on: 'accountId' },
          ],
          cardinality: 'oneToMany',
        },
      ],
      permissions: {
        'db:Project': {
          actions: {
            read: {
              any: [
                { rel: 'crm:Account', action: 'read' },
                {
                  rel: 'actor:Role',
                  arrayOperator: 'any',
                  condition: {
                    rule: { field: 'name', operator: Operator.equals, value: 'admin' },
                  },
                },
              ],
            },
          },
        },
        'crm:Account': {
          actions: { read: null },
        },
      },
    });

    expect(sorted(relationDelegationResources(bridgedMap, 'db:Project', 'read'))).toEqual([
      'crm:Account',
      'db:Project',
    ]);
  });

  it('terminates on self-referencing relation cycles and ignores unknown or prototype action names', () => {
    expect(sorted(relationDelegationResources(baseMap, 'db:Folder', 'read'))).toEqual([
      'db:Folder',
      'db:Organization',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Unknown', 'read'))).toEqual([
      'db:Unknown',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', 'missingAction'))).toEqual([
      'db:Project',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', 'toString'))).toEqual([
      'db:Project',
    ]);
    expect(sorted(relationDelegationResources(baseMap, 'db:Project', 'constructor'))).toEqual([
      'db:Project',
    ]);
  });

  it('stays consistent before and after freeze and isolates the memoized cache from caller mutation', () => {
    const freshMap = mapWith(
      mapOf({
        'db:Organization': {},
        'db:Space': { organization: 'db:Organization' },
      }),
      {
        permissions: {
          'db:Organization': { actions: { read: null } },
          'db:Space': { actions: { read: null } },
        },
      },
    );

    expect(sorted(relationDelegationResources(freshMap, 'db:Space', 'read'))).toEqual(['db:Space']);

    // Mutate before freeze: unfrozen permissions must not be stale-cached.
    freshMap.permissions['db:Space'] = {
      actions: { read: { rel: 'organization', action: 'read' } },
    };
    expect(sorted(relationDelegationResources(freshMap, 'db:Space', 'read'))).toEqual([
      'db:Organization',
      'db:Space',
    ]);

    // Invoke reflector to trigger deepFreeze, then verify memoization + cache isolation.
    const reflect = makeRebacAdmittedRecords(freshMap);
    reflect(createPermissions(), { resource: 'db:Space' }, 'read');
    expect(Object.isFrozen(freshMap.permissions)).toBe(true);

    const first = relationDelegationResources(freshMap, 'db:Space', 'read');
    expect(sorted(first)).toEqual(['db:Organization', 'db:Space']);
    (first as Set<string>).add('db:Poisoned');
    expect(sorted(relationDelegationResources(freshMap, 'db:Space', 'read'))).toEqual([
      'db:Organization',
      'db:Space',
    ]);
  });

  it('contract: supplying rowRuleShapes for exactly relationDelegationResources satisfies makeRebacAdmittedRecords without row_permission_rules refusal', () => {
    const jsonColumn = { kind: 'scalar', type: 'Json', isList: false } as const;
    const dbMap = baseMap.fieldMaps.db;
    if (!dbMap) throw new Error('expected db fieldMap');
    const mapWithPermissionRulesOnEveryModel: SchemaMap = {
      ...baseMap,
      fieldMaps: {
        ...baseMap.fieldMaps,
        db: {
          ...dbMap,
          models: Object.fromEntries(
            Object.entries(dbMap.models).map(([modelName, modelDef]) => [
              modelName,
              {
                ...modelDef,
                fields: { ...modelDef.fields, permissionRules: jsonColumn },
              },
            ]),
          ),
        },
      },
    };

    const reflect = makeRebacAdmittedRecords(mapWithPermissionRulesOnEveryModel);
    const permix = createPermissions();
    const cases: [string, string][] = [
      ['db:Organization', 'read'],
      ['db:Space', 'read'],
      ['db:Project', 'read'],
      ['db:Project', 'delete'],
      ['db:ProjectIntegration', 'read'],
      ['db:Artifact', 'read'],
    ];

    for (const [resource, action] of cases) {
      const resources = relationDelegationResources(
        mapWithPermissionRulesOnEveryModel,
        resource,
        action,
      );
      const rowRuleShapes = Object.fromEntries([...resources].map((key) => [key, []]));
      expect(() => reflect(permix, { resource, rowRuleShapes }, action)).not.toThrow();
    }
  });
});
