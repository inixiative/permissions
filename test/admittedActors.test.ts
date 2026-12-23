import { describe, expect, test } from 'bun:test';
import type { FieldMap } from '@inixiative/field-map';
import {
  type Bridge,
  type Condition,
  check as checkRule,
  DateOperator,
  Operator,
} from '@inixiative/json-rules';
import {
  type ActorRequirement,
  type AdmittedActors,
  createPermissions,
  type EntitlementEntry,
  makeKindRules,
  makeRebacAdmittedActors,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  type PermissionEntry,
  type Permix,
  ReflectionRefusal,
  type Row,
  ruleFieldEqualsPath,
  type SchemaMap,
  type SetupOptions,
  type Subject,
} from '../index';
import { withExactStrings } from '../src/core/exactStrings';
import { resolvedSchemaMap } from '../src/core/resolvedSchemaMap';
import {
  bridgesBetweenSuppliedMaps,
  dictionaryOnceOver,
  recordWithSuppliedData,
} from '../src/core/supplied';

const setupPermix = async (
  entries: PermissionEntry | PermissionEntry[],
  options?: SetupOptions,
): Promise<Permix> => {
  const permix = createPermissions();
  await permix.setup(entries, options);
  return permix;
};

const dbFieldMap: FieldMap = {
  models: {
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        name: { kind: 'scalar', type: 'String' },
      },
    },
    Organization: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        slug: { kind: 'scalar', type: 'String' },
        createdAt: { kind: 'scalar', type: 'DateTime' },
      },
    },
    Space: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        organizationId: { kind: 'scalar', type: 'String' },
        parentId: { kind: 'scalar', type: 'String' },
        organization: {
          kind: 'object',
          type: 'Organization',
          isList: false,
          fromFields: ['organizationId'],
          toFields: ['id'],
        },
        parent: {
          kind: 'object',
          type: 'Space',
          isList: false,
          fromFields: ['parentId'],
          toFields: ['id'],
        },
      },
    },
    Contact: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        ownerModel: { kind: 'enum', type: 'OwnerModel' },
        userId: { kind: 'scalar', type: 'String' },
        organizationId: { kind: 'scalar', type: 'String' },
        spaceId: { kind: 'scalar', type: 'String' },
        integrationId: { kind: 'scalar', type: 'String' },
        visibility: { kind: 'scalar', type: 'String' },
        expiresAt: { kind: 'scalar', type: 'DateTime' },
        tags: { kind: 'scalar', type: 'String', isList: true },
        crmAccountId: { kind: 'scalar', type: 'String' },
        permissionRules: { kind: 'scalar', type: 'Json' },
        user: {
          kind: 'object',
          type: 'User',
          isList: false,
          fromFields: ['userId'],
          toFields: ['id'],
        },
        organization: {
          kind: 'object',
          type: 'Organization',
          isList: false,
          fromFields: ['organizationId'],
          toFields: ['id'],
        },
        space: {
          kind: 'object',
          type: 'Space',
          isList: false,
          fromFields: ['spaceId'],
          toFields: ['id'],
        },
        grants: {
          kind: 'object',
          type: 'ContactGrant',
          isList: true,
          annotations: { permissions: { down: ['space'] } },
        },
      },
    },
    ContactGrant: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        contactId: { kind: 'scalar', type: 'String' },
        spaceId: { kind: 'scalar', type: 'String' },
        expiresAt: { kind: 'scalar', type: 'DateTime' },
        contact: {
          kind: 'object',
          type: 'Contact',
          isList: false,
          fromFields: ['contactId'],
          toFields: ['id'],
        },
        space: {
          kind: 'object',
          type: 'Space',
          isList: false,
          fromFields: ['spaceId'],
          toFields: ['id'],
        },
      },
    },
    Diamond: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        leftId: { kind: 'scalar', type: 'String' },
        rightId: { kind: 'scalar', type: 'String' },
        left: {
          kind: 'object',
          type: 'Space',
          isList: false,
          fromFields: ['leftId'],
          toFields: ['id'],
        },
        right: {
          kind: 'object',
          type: 'Space',
          isList: false,
          fromFields: ['rightId'],
          toFields: ['id'],
        },
      },
    },
  },
};

const crmFieldMap: FieldMap = {
  models: {
    Account: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        tier: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const directoryFieldMap: FieldMap = {
  models: {
    OrgInfo: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        slug: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const securityFieldMap: FieldMap = {
  models: {
    Posture: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        compliant: { kind: 'scalar', type: 'Boolean' },
      },
    },
    Membership: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        userId: { kind: 'scalar', type: 'String' },
        role: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

const actorFieldMap: FieldMap = {
  models: {
    Acting: {
      fields: {
        model: { kind: 'enum', type: 'ActingModel', values: ['User', 'Token', 'Signet'] },
      },
    },
    Clock: {
      fields: {
        now: { kind: 'scalar', type: 'DateTime' },
      },
    },
    User: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        organizationId: { kind: 'scalar', type: 'String' },
        startedAt: { kind: 'scalar', type: 'DateTime' },
        devices: { kind: 'object', type: 'Device', isList: true },
      },
    },
    Device: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        postureId: { kind: 'scalar', type: 'String' },
        trusted: { kind: 'scalar', type: 'Boolean' },
        label: { kind: 'scalar', type: 'String' },
      },
    },
    Token: {
      fields: {
        id: { kind: 'scalar', type: 'String' },
        ownerModel: { kind: 'enum', type: 'TokenOwner', values: ['User', 'Integration'] },
        integrationId: { kind: 'scalar', type: 'String' },
      },
    },
  },
};

type Resource =
  | 'db:User'
  | 'db:Organization'
  | 'db:Space'
  | 'db:Contact'
  | 'db:ContactGrant'
  | 'db:Diamond'
  | 'crm:Account';

const polymorphism = {
  db: {
    Contact: {
      axes: [
        {
          field: 'ownerModel',
          fkMap: {
            User: ['userId'],
            Organization: ['organizationId'],
            Space: ['spaceId'],
          },
        },
      ],
    },
  },
};

const bridges: Bridge[] = [
  {
    endpoints: [{ fieldMap: 'db' as const }, { fieldMap: 'actor' as const, model: 'Acting' }],
    cardinality: 'oneToOne' as const,
  },
  {
    endpoints: [{ fieldMap: 'db' as const }, { fieldMap: 'actor' as const, model: 'Clock' }],
    cardinality: 'oneToOne' as const,
  },
  {
    endpoints: [{ fieldMap: 'db' as const }, { fieldMap: 'actor' as const, model: 'User' }],
    cardinality: 'oneToOne' as const,
  },
  {
    endpoints: [{ fieldMap: 'db' as const }, { fieldMap: 'actor' as const, model: 'Token' }],
    cardinality: 'oneToOne' as const,
  },
  {
    endpoints: [
      { fieldMap: 'actor', model: 'User', on: 'organizationId' },
      { fieldMap: 'directory', model: 'OrgInfo', on: 'id' },
    ],
    cardinality: 'oneToOne',
  },
  {
    endpoints: [
      { fieldMap: 'actor', model: 'Device', on: 'postureId' },
      { fieldMap: 'security', model: 'Posture', on: 'id' },
    ],
    cardinality: 'oneToOne',
  },
  {
    endpoints: [
      { fieldMap: 'actor', model: 'User', on: 'id' },
      { fieldMap: 'security', model: 'Membership', on: 'userId' },
    ],
    cardinality: 'oneToMany',
  },
  {
    endpoints: [
      { fieldMap: 'crm', model: 'Account', on: 'id' },
      { fieldMap: 'db', model: 'Contact', on: 'crmAccountId' },
    ],
    cardinality: 'oneToMany',
  },
];

const kinds = makeKindRules({
  fieldMaps: {
    db: dbFieldMap,
    crm: crmFieldMap,
    actor: actorFieldMap,
    directory: directoryFieldMap,
    security: securityFieldMap,
  },
  polymorphismRegistries: polymorphism,
  bridges,
});

const actorIsUser = kinds.ruleKindIsOneOf('actor:Acting', 'model', ['User']);

const schemaMap: SchemaMap<Resource> = {
  fieldMaps: {
    db: dbFieldMap,
    crm: crmFieldMap,
    actor: actorFieldMap,
    directory: directoryFieldMap,
    security: securityFieldMap,
  },
  polymorphismRegistries: polymorphism,
  bridges,
  permissions: {
    'db:User': {
      actions: {
        read: 'own',
        own: null,
      },
    },
    'db:Organization': {
      actions: {
        read: 'operate',
        operate: 'manage',
        manage: 'own',
        own: null,
      },
    },
    'db:Space': {
      actions: {
        read: { any: ['operate', { rel: 'organization', action: 'read' }] },
        operate: 'manage',
        manage: { any: ['own', { rel: 'organization', action: 'manage' }] },
        own: null,
      },
    },
    'db:Contact': {
      actions: {
        read: {
          any: [
            'operate',
            { rule: { field: 'visibility', operator: Operator.equals, value: 'public' } },
            kinds.ruleActionThroughEachKind('db:Contact', 'ownerModel', 'read'),
          ],
        },
        operate: 'manage',
        // Non-standard chain: manage wraps `all`, so `own` does NOT imply `read` via resourceDelegationActions.
        manage: {
          all: [actorIsUser, 'own'],
        },
        own: null,
        readViaGrant: {
          rel: 'grants',
          arrayOperator: 'any',
          condition: {
            all: [
              {
                rule: {
                  all: [
                    { field: 'expiresAt', operator: Operator.exists },
                    {
                      field: 'expiresAt',
                      dateOperator: DateOperator.after,
                      path: 'actor:Clock.now',
                    },
                  ],
                },
              },
              { rel: 'space', action: 'own' },
            ],
          },
        },
        readViaCrm: {
          all: [
            { rel: 'crm:Account', action: 'read' },
            { rel: 'organization', action: 'read' },
          ],
        },
        readByIntegrationToken: {
          all: [
            kinds.ruleKindIsOneOf('actor:Acting', 'model', ['Token']),
            ruleFieldEqualsPath('integrationId', 'actor:Token.integrationId'),
          ],
        },
        readByTrustedDevice: {
          rel: 'actor:User.devices',
          arrayOperator: 'any',
          condition: {
            rule: {
              all: [
                { field: 'trusted', operator: Operator.equals, value: true },
                { field: 'label', operator: Operator.equals, value: 'MacBook' },
              ],
            },
          },
        },
        readByCompliantDevice: {
          rel: 'actor:User.devices',
          arrayOperator: 'any',
          condition: {
            rule: {
              field: 'security:Posture.compliant',
              operator: Operator.equals,
              value: true,
            },
          },
        },
        readBySecurityMembership: {
          rel: 'actor:User.security:Membership',
          arrayOperator: 'any',
          condition: {
            rule: {
              field: 'role',
              operator: Operator.equals,
              value: 'admin',
            },
          },
        },
      },
    },
    'db:ContactGrant': {
      actions: {
        read: { rel: 'space', action: 'read' },
      },
    },
    'db:Diamond': {
      actions: {
        read: {
          any: [
            { rel: 'left', action: 'read' },
            { rel: 'right', action: 'read' },
          ],
        },
      },
    },
    'crm:Account': {
      actions: {
        read: null,
      },
    },
  },
};

/** Exact evaluator for `ActorRequirement` (test oracle). */
const evalRequirement = (
  requirement: ActorRequirement<Resource>,
  permix: Permix,
  actorData: Record<string, Row[]>,
): boolean => {
  if (typeof requirement === 'boolean') return requirement;
  if ('grant' in requirement) {
    const { resource, action, id } = requirement.grant;
    return permix.check(resource, action, id ?? undefined);
  }
  if ('rule' in requirement) {
    const resolved = resolvedSchemaMap(schemaMap);
    const suppliedDictionary = dictionaryOnceOver(
      bridgesBetweenSuppliedMaps(resolved),
      actorData,
    )();
    const filled = recordWithSuppliedData(
      resolved,
      'db:Contact',
      {},
      actorData,
      suppliedDictionary,
    );
    return withExactStrings(() => checkRule(requirement.rule, filled) === true);
  }
  if ('any' in requirement)
    return requirement.any.some((child) => evalRequirement(child, permix, actorData));
  return requirement.all.every((child) => evalRequirement(child, permix, actorData));
};

/** Whether a candidate entitlement store entry matches any emitted `EntitlementCandidate`. */
const entryMatchesCandidates = (
  candidates: AdmittedActors<Resource>['entitlementCandidates'],
  entry: EntitlementEntry,
): boolean =>
  candidates.some(
    (candidate) =>
      candidate.resource === entry.resource &&
      Object.entries(entry.actions).some(
        ([action, allowed]) => allowed === true && candidate.actions.includes(action),
      ) &&
      candidate.anchors.some(
        (anchor) =>
          anchor.resource === entry.anchor.resource &&
          anchor.id === entry.anchor.id &&
          anchor.path === entry.anchor.path,
      ),
  );

describe('makeRebacAdmittedActors', () => {
  const check = makeRebacCheck(schemaMap);
  const admittedActors = makeRebacAdmittedActors(schemaMap);

  test('direct grants, delegation, polymorphic owner hops, and diamond dedup', async () => {
    const org = { id: 'o1', slug: 'acme' };
    const space = { id: 's1', organizationId: 'o1', organization: org };
    const contact = {
      id: 'c1',
      ownerModel: 'Space',
      spaceId: 's1',
      organizationId: 'o1',
      visibility: 'private',
      space,
      organization: org,
    };

    const result = admittedActors(
      {
        resource: 'db:Contact',
        record: contact,
        bridgeData: { 'actor:Acting': [{ model: 'User' }] },
      },
      'read',
    );

    // Must not collapse to boolean; must include Contact, Space, and Organization grants
    expect(typeof result.requirement).toBe('object');
    // Candidates: Contact (read, operate, manage, plus own because actorIsUser=true walked manage -> own!), Space, Organization
    const contactCand = result.entitlementCandidates.find((c) => c.resource === 'db:Contact');
    expect(contactCand).toBeDefined();
    expect([...(contactCand?.actions ?? [])].sort()).toEqual(['manage', 'operate', 'own', 'read']);

    // When actorIsUser is false (Token), manage short-circuits before visiting `own`, so `own` is NOT collected
    const tokenResult = admittedActors(
      {
        resource: 'db:Contact',
        record: contact,
        bridgeData: { 'actor:Acting': [{ model: 'Token' }] },
      },
      'read',
    );
    const tokenContactCand = tokenResult.entitlementCandidates.find(
      (c) => c.resource === 'db:Contact',
    );
    expect([...(tokenContactCand?.actions ?? [])].sort()).toEqual(['manage', 'operate', 'read']);
    // Polymorphic kinds enforced: Space anchor is reached via `space`, NOT `organization` (ownerModel is Space!)
    expect(contactCand?.anchors).toEqual([
      { resource: 'db:Contact', id: 'c1' },
      { resource: 'db:Space', id: 's1', path: 'space' },
      { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
    ]);

    // Parity against makeRebacCheck across diverse actors
    const actors = [
      { name: 'no grants', permix: createPermissions() },
      {
        name: 'contact read id-keyed grant',
        permix: await setupPermix({
          resource: 'db:Contact',
          id: 'c1',
          actions: { read: true },
        }),
      },
      {
        name: 'contact read wrong id',
        permix: await setupPermix({
          resource: 'db:Contact',
          id: 'c2',
          actions: { read: true },
        }),
      },
      {
        name: 'contact own (does NOT reach manage without actorIsUser, DOES with User)',
        permix: await setupPermix({
          resource: 'db:Contact',
          id: 'c1',
          actions: { own: true },
        }),
      },
      {
        name: 'org own resource-wide',
        permix: await setupPermix({
          resource: 'db:Organization',
          actions: { own: true },
        }),
      },
      {
        name: 'space operate',
        permix: await setupPermix({
          resource: 'db:Space',
          id: 's1',
          actions: { operate: true },
        }),
      },
    ];

    const actorData = { 'actor:Acting': [{ model: 'User' }] };
    for (const actor of actors) {
      expect(evalRequirement(result.requirement, actor.permix, actorData)).toBe(
        check(
          actor.permix,
          { resource: 'db:Contact', record: contact, bridgeData: actorData },
          'read',
        ),
      );
    }
  });

  test('id: null means resource-wide grant ONLY (never matches id-keyed grants)', async () => {
    const unsavedOrg = { slug: 'draft' }; // no id!
    const result = admittedActors({ resource: 'db:Organization', record: unsavedOrg }, 'read');

    expect(result.requirement).toEqual({
      any: [
        { grant: { resource: 'db:Organization', action: 'read', id: null } },
        { grant: { resource: 'db:Organization', action: 'operate', id: null } },
        { grant: { resource: 'db:Organization', action: 'manage', id: null } },
        { grant: { resource: 'db:Organization', action: 'own', id: null } },
      ],
    });
    // No anchors when record has no id and no parent rows
    expect(result.entitlementCandidates).toEqual([]);

    const rowHolder = await setupPermix({
      resource: 'db:Organization',
      id: 'o1',
      actions: { read: true },
    });
    const wideHolder = await setupPermix({
      resource: 'db:Organization',
      actions: { read: true },
    });

    expect(evalRequirement(result.requirement, rowHolder, {})).toBe(false);
    expect(check(rowHolder, { resource: 'db:Organization', record: unsavedOrg }, 'read')).toBe(
      false,
    );
    expect(evalRequirement(result.requirement, wideHolder, {})).toBe(true);
    expect(check(wideHolder, { resource: 'db:Organization', record: unsavedOrg }, 'read')).toBe(
      true,
    );
  });

  test('superadmins are excluded from requirement by design', () => {
    const org = { id: 'o1', slug: 'acme' };
    const result = admittedActors({ resource: 'db:Organization', record: org }, 'own');
    expect(result.requirement).toEqual({
      grant: { resource: 'db:Organization', action: 'own', id: 'o1' },
    });
  });

  test('boolean collapse clears entitlementCandidates (both true and false)', () => {
    const org = { id: 'o1', slug: 'acme' };
    const publicContact = {
      id: 'c1',
      ownerModel: 'Organization',
      organizationId: 'o1',
      visibility: 'public',
      organization: org,
    };

    const publicResult = admittedActors({ resource: 'db:Contact', record: publicContact }, 'read');
    expect(publicResult).toEqual({ requirement: true, entitlementCandidates: [] });

    // `all` with a false branch (actorIsUser bound to Token) collapses to false with no candidates
    const privateContact = { ...publicContact, visibility: 'private' };
    const deniedResult = admittedActors(
      {
        resource: 'db:Contact',
        record: privateContact,
        bridgeData: { 'actor:Acting': [{ model: 'Token' }] },
      },
      'manage',
    );
    // Contact.manage still has direct grant `db:Contact:c1 manage` at walkAction, so check inline `all`
    expect(deniedResult.requirement).toEqual({
      grant: { resource: 'db:Contact', action: 'manage', id: 'c1' },
    });

    const impossibleInline = admittedActors(
      {
        resource: 'db:Contact',
        record: privateContact,
        bridgeData: { 'actor:Acting': [{ model: 'Token' }] },
      },
      { all: [{ rel: 'organization', action: 'read' }, actorIsUser] },
    );
    expect(impossibleInline).toEqual({ requirement: false, entitlementCandidates: [] });
  });

  test('two-pass entitlement confirmation: multi-hop chains, cycles, dead granters, case-sensitive where, and all', async () => {
    const org = { id: 'o1', slug: 'acme' };
    const space = { id: 's1', organizationId: 'o1', organization: org };
    const contact = {
      id: 'c1',
      ownerModel: 'Space',
      spaceId: 's1',
      visibility: 'private',
      space,
    };

    const rootOwner = await setupPermix({
      resource: 'db:Organization',
      id: 'o1',
      actions: { own: true },
    });
    const deadOwner = createPermissions();

    // 1. Live 1-hop entitlement on Space anchored at Organization
    const liveSpaceEntry: EntitlementEntry = {
      resource: 'db:Space',
      actions: { read: true },
      anchor: { resource: 'db:Organization', id: 'o1', path: 'organization' },
    };
    const holderLive = await setupPermix(liveSpaceEntry, { owner: rootOwner });

    // 2. Live 2-hop chain: holder2 <- holderLive <- rootOwner
    const liveContactEntry: EntitlementEntry = {
      resource: 'db:Contact',
      actions: { operate: true },
      anchor: { resource: 'db:Space', id: 's1', path: 'space' },
      where: { field: 'visibility', operator: Operator.equals, value: 'private' },
    };
    const holderChain = await setupPermix(liveContactEntry, { owner: holderLive });

    const exceptVisibility = (value: string): EntitlementEntry => ({
      ...liveContactEntry,
      where: {
        all: [
          { field: 'visibility', operator: Operator.exists },
          { field: 'visibility', operator: Operator.notEquals, value },
        ],
      },
    });
    const included = exceptVisibility('public');
    const excluded = exceptVisibility('private');

    // 3. Dead granter
    const holderDead = await setupPermix(liveSpaceEntry, { owner: deadOwner });

    // 4. Case-mismatched `where` (must fail exact strings!)
    const wrongCaseEntry: EntitlementEntry = {
      resource: 'db:Contact',
      actions: { read: true },
      anchor: { resource: 'db:Contact', id: 'c1' },
      where: { field: 'visibility', operator: Operator.equals, value: 'PRIVATE' },
    };
    const holderWrongCase = await setupPermix(wrongCaseEntry, { owner: rootOwner });

    // 5. Cyclic entitlements A <-> B (neither grounded)
    const cycleA = createPermissions();
    const cycleB = createPermissions();
    const cycleEntry: EntitlementEntry = {
      resource: 'db:Organization',
      actions: { read: true },
      anchor: { resource: 'db:Organization', id: 'o1' },
    };
    await cycleA.setup(cycleEntry, { owner: cycleB });
    await cycleB.setup(cycleEntry, { owner: cycleA });

    const result = admittedActors(
      {
        resource: 'db:Contact',
        record: contact,
        bridgeData: { 'actor:Acting': [{ model: 'User' }] },
      },
      'read',
    );

    const store: {
      name: string;
      permix: Permix;
      entries: EntitlementEntry[];
      expected: boolean;
    }[] = [
      { name: 'holderLive', permix: holderLive, entries: [liveSpaceEntry], expected: true },
      {
        name: 'included',
        permix: await setupPermix(included, { owner: holderLive }),
        entries: [included],
        expected: true,
      },
      {
        name: 'excluded',
        permix: await setupPermix(excluded, { owner: holderLive }),
        entries: [excluded],
        expected: false,
      },
      { name: 'holderChain', permix: holderChain, entries: [liveContactEntry], expected: true },
      { name: 'holderDead', permix: holderDead, entries: [liveSpaceEntry], expected: false },
      {
        name: 'holderWrongCase',
        permix: holderWrongCase,
        entries: [wrongCaseEntry],
        expected: false,
      },
      { name: 'cycleA', permix: cycleA, entries: [cycleEntry], expected: false },
    ];

    const subject: Subject<Resource> = {
      resource: 'db:Contact',
      record: contact,
      bridgeData: { 'actor:Acting': [{ model: 'User' }] },
    };

    for (const actor of store) {
      const staticAdmitted = evalRequirement(
        result.requirement,
        actor.permix,
        subject.bridgeData ?? {},
      );
      const isCandidate = actor.entries.some((entry) =>
        entryMatchesCandidates(result.entitlementCandidates, entry),
      );
      // Every truly admitted entitlement holder MUST be surfaced as a candidate
      const twoPassAdmitted =
        staticAdmitted || (isCandidate && check(actor.permix, subject, 'read'));
      expect(twoPassAdmitted).toBe(actor.expected);
      expect(twoPassAdmitted).toBe(check(actor.permix, subject, 'read'));
    }

    // Entitlement inside `all` (grant on crm:Account + entitlement on db:Organization)
    const crmAccount = { id: 'a1', tier: 'pro' };
    const bridgedContact = {
      ...contact,
      crmAccountId: 'a1',
      organizationId: 'o1',
      organization: org,
    };
    const allSubject: Subject<Resource> = {
      resource: 'db:Contact',
      record: bridgedContact,
      bridgeData: { 'crm:Account': [crmAccount] },
    };
    const allResult = admittedActors(allSubject, 'readViaCrm');
    const orgEntry: EntitlementEntry = {
      resource: 'db:Organization',
      actions: { read: true },
      anchor: { resource: 'db:Organization', id: 'o1' },
    };
    const mixedHolder = await setupPermix([
      { resource: 'crm:Account', id: 'a1', actions: { read: true } },
    ]);
    await mixedHolder.setup(orgEntry, { owner: rootOwner });
    const entitledOnlyHolder = await setupPermix(orgEntry, { owner: rootOwner });

    expect(entryMatchesCandidates(allResult.entitlementCandidates, orgEntry)).toBe(true);
    expect(check(mixedHolder, allSubject, 'readViaCrm')).toBe(true);
    expect(check(entitledOnlyHolder, allSubject, 'readViaCrm')).toBe(false);
  });

  test('partial supplied bridgeData: Clock folds expiration; Acting specializes actor kind; omitted stays symbolic', () => {
    const org = { id: 'o1', slug: 'acme' };
    const space = { id: 's1', organizationId: 'o1', organization: org };
    const now = new Date('2026-12-15T12:00:00Z');
    const expiredGrant = {
      id: 'g-expired',
      contactId: 'c1',
      spaceId: 's1',
      expiresAt: new Date('2026-12-14T00:00:00Z'),
      space,
    };
    const liveGrant = {
      id: 'g-live',
      contactId: 'c1',
      spaceId: 's1',
      expiresAt: new Date('2026-12-20T00:00:00Z'),
      space,
    };
    const contactWithExpired = { id: 'c1', grants: [expiredGrant] };
    const contactWithLive = { id: 'c1', grants: [expiredGrant, liveGrant] };

    // Expired grant folds to false (no Space grant leaked!)
    const expiredRes = admittedActors(
      {
        resource: 'db:Contact',
        record: contactWithExpired,
        bridgeData: { 'actor:Clock': [{ now }] },
      },
      'readViaGrant',
    );
    expect(expiredRes.requirement).toEqual({
      grant: { resource: 'db:Contact', action: 'readViaGrant', id: 'c1' },
    });

    // Live grant surfaces Space grants AND enforces `walk.under` (`down: ['space']` excludes `space.organization`!)
    const liveRes = admittedActors(
      {
        resource: 'db:Contact',
        record: contactWithLive,
        bridgeData: { 'actor:Clock': [{ now }] },
      },
      'readViaGrant',
    );
    const spaceCand = liveRes.entitlementCandidates.find((c) => c.resource === 'db:Space');
    expect(spaceCand).toBeDefined();
    // Under `down: ['space']`, `organization` is outside `down`, so ONLY `db:Space:s1` is an anchor!
    expect(spaceCand?.anchors).toEqual([{ resource: 'db:Space', id: 's1' }]);

    // Forgetting actor:Clock refuses fail-closed rather than leaking an uninvertible DateOperator
    expect(() =>
      admittedActors({ resource: 'db:Contact', record: contactWithLive }, 'readViaGrant'),
    ).toThrow(ReflectionRefusal);

    // Binding actor:Acting to a non-matching row folds to false
    const tokenActing = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: { 'actor:Acting': [{ model: 'Token' }] },
      },
      actorIsUser,
    );
    expect(tokenActing).toEqual({ requirement: false, entitlementCandidates: [] });

    // Empty supplied bridge array throws identically to makeRebacCheck
    expect(() =>
      admittedActors(
        { resource: 'db:Contact', record: { id: 'c1' }, bridgeData: { 'actor:Acting': [] } },
        actorIsUser,
      ),
    ).toThrow(/give it one row/);

    // Omitting actor:Acting leaves exact-string stamped `{ rule }`
    const freeActing = admittedActors(
      { resource: 'db:Contact', record: { id: 'c1' } },
      actorIsUser,
    );
    expect(freeActing.requirement).toEqual({
      rule: {
        field: 'actor:Acting.model',
        operator: Operator.equals,
        value: 'User',
        caseInsensitive: false,
      },
    });
  });

  test('record-vs-actor equals flip (null, empty string, value, Date, unsafe BigInt, and DateTime asymmetry refusal)', () => {
    const checkRuleParity = (record: Row, tokenRows: Row[], actingModel = 'Token') => {
      const result = admittedActors({ resource: 'db:Contact', record }, 'readByIntegrationToken');
      const actorData = {
        'actor:Acting': [{ model: actingModel }],
        'actor:Token': tokenRows,
      };
      const empty = createPermissions();
      expect(evalRequirement(result.requirement, empty, actorData)).toBe(
        check(
          empty,
          { resource: 'db:Contact', record, bridgeData: actorData },
          'readByIntegrationToken',
        ),
      );
      return result;
    };

    // Normal string id
    const normal = checkRuleParity({ id: 'c1', integrationId: 'int-1' }, [
      { integrationId: 'int-1' },
    ]);
    checkRuleParity({ id: 'c1', integrationId: 'int-1' }, [{ integrationId: 'INT-1' }]); // case-sensitive!
    checkRuleParity({ id: 'c1', integrationId: 'int-1' }, [{ integrationId: 'int-2' }]);
    expect(normal.requirement).toEqual({
      any: [
        { grant: { resource: 'db:Contact', action: 'readByIntegrationToken', id: 'c1' } },
        {
          rule: {
            all: [
              {
                field: 'actor:Acting.model',
                operator: Operator.equals,
                value: 'Token',
                caseInsensitive: false,
              },
              {
                field: 'actor:Token.integrationId',
                operator: Operator.equals,
                value: 'int-1',
                caseInsensitive: false,
              },
            ],
          },
        },
      ],
    });

    // Null integrationId: sibling `exists` folds to false!
    const nullRes = checkRuleParity({ id: 'c1', integrationId: null }, [{ integrationId: null }]);
    expect(nullRes.requirement).toEqual({
      grant: { resource: 'db:Contact', action: 'readByIntegrationToken', id: 'c1' },
    });

    // Empty string `''`: `exists` is TRUE, flips to `equals ''`!
    checkRuleParity({ id: 'c1', integrationId: '' }, [{ integrationId: '' }]);
    checkRuleParity({ id: 'c1', integrationId: '' }, [{ integrationId: null }]);

    // Date on known LHS stamps coerceType: 'DateTime'
    const iso = '2026-12-15T12:00:00.000Z';
    const dateRes = admittedActors(
      { resource: 'db:Contact', record: { id: 'c1', expiresAt: new Date(iso) } },
      ruleFieldEqualsPath('expiresAt', 'actor:User.startedAt'),
    );
    expect(dateRes.requirement).toEqual({
      rule: {
        field: 'actor:User.startedAt',
        operator: Operator.equals,
        value: new Date(iso),
        coerceType: 'DateTime',
        caseInsensitive: false,
      },
    });
    expect(
      evalRequirement(dateRes.requirement, createPermissions(), {
        'actor:User': [{ startedAt: iso }],
      }),
    ).toBe(true);

    // String on known LHS compared against DateTime symbolic column without coerceType MUST refuse
    expect(() =>
      admittedActors(
        { resource: 'db:Contact', record: { id: 'c1', visibility: iso } },
        ruleFieldEqualsPath('visibility', 'actor:User.startedAt'),
      ),
    ).toThrow(ReflectionRefusal);

    // Date on known LHS compared against non-DateTime (String) symbolic column without coerceType MUST refuse
    expect(() =>
      admittedActors(
        { resource: 'db:Contact', record: { id: 'c1', expiresAt: new Date(iso) } },
        ruleFieldEqualsPath('expiresAt', 'actor:Token.integrationId'),
      ),
    ).toThrow(ReflectionRefusal);

    // Non-invertible operators refuse fail-closed
    for (const operator of [
      Operator.startsWith,
      Operator.contains,
      Operator.lessThan,
      Operator.in,
    ]) {
      expect(() =>
        admittedActors(
          { resource: 'db:Contact', record: { id: 'c1', integrationId: 'int-1' } },
          {
            rule: {
              all: [
                { field: 'integrationId', operator: Operator.exists },
                { field: 'integrationId', operator, path: 'actor:Token.integrationId' },
              ],
            },
          },
        ),
      ).toThrow(ReflectionRefusal);
    }

    // Unsafe BigInt (including inside an array) throws RangeError identically to makeRebacCheck
    const unsafeBigIntRecord = { id: 'c1', tags: [BigInt(Number.MAX_SAFE_INTEGER) + 1n] };
    expect(() =>
      admittedActors(
        { resource: 'db:Contact', record: unsafeBigIntRecord },
        ruleFieldEqualsPath('tags', 'actor:Token.integrationId'),
      ),
    ).toThrow(RangeError);
    expect(() =>
      check(
        createPermissions(),
        { resource: 'db:Contact', record: unsafeBigIntRecord },
        ruleFieldEqualsPath('tags', 'actor:Token.integrationId'),
      ),
    ).toThrow(RangeError);
  });

  test('supplied ListCheck folds when bound and emits exact-string ArrayCondition when omitted', () => {
    const contact = { id: 'c1' };

    // Unbound -> emits ArrayCondition on actor:User.devices
    const free = admittedActors({ resource: 'db:Contact', record: contact }, 'readByTrustedDevice');
    const empty = createPermissions();
    const matchingUser = {
      'actor:User': [{ id: 'u1', devices: [{ id: 'd1', trusted: true, label: 'MacBook' }] }],
    };
    const wrongCaseUser = {
      'actor:User': [{ id: 'u1', devices: [{ id: 'd1', trusted: true, label: 'macbook' }] }],
    };
    const untrustedUser = {
      'actor:User': [{ id: 'u1', devices: [{ id: 'd1', trusted: false, label: 'MacBook' }] }],
    };

    for (const actorData of [matchingUser, wrongCaseUser, untrustedUser]) {
      expect(evalRequirement(free.requirement, empty, actorData)).toBe(
        check(
          empty,
          { resource: 'db:Contact', record: contact, bridgeData: actorData },
          'readByTrustedDevice',
        ),
      );
    }

    // Bound -> folds concretely to true / grant-only
    const boundTrue = admittedActors(
      { resource: 'db:Contact', record: contact, bridgeData: matchingUser },
      'readByTrustedDevice',
    );
    expect(boundTrue).toEqual({ requirement: true, entitlementCandidates: [] });

    const boundFalse = admittedActors(
      { resource: 'db:Contact', record: contact, bridgeData: untrustedUser },
      'readByTrustedDevice',
    );
    expect(boundFalse.requirement).toEqual({
      grant: { resource: 'db:Contact', action: 'readByTrustedDevice', id: 'c1' },
    });
  });

  test('joined supplied-to-supplied bridges (oneToOne, oneToMany, and inside supplied ListCheck) respect partial bridgeData', () => {
    const rule = {
      rule: {
        all: [
          { field: 'actor:User.id', operator: Operator.equals, value: 'u1' },
          { field: 'actor:User.directory:OrgInfo.slug', operator: Operator.equals, value: 'acme' },
        ],
      },
    };
    // Give actor:User only (omit directory:OrgInfo) -> User.id folds to true, User.directory:OrgInfo.slug stays symbolic
    const partial = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: { 'actor:User': [{ id: 'u1', organizationId: 'o1' }] },
      },
      rule,
    );
    expect(partial.requirement).toEqual({
      rule: {
        field: 'actor:User.directory:OrgInfo.slug',
        operator: Operator.equals,
        value: 'acme',
        caseInsensitive: false,
      },
    });

    // Joined supplied model given `[]` folds as absent (false), matching makeRebacCheck
    const joinedEmpty = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: {
          'actor:User': [{ id: 'u1', organizationId: 'o1' }],
          'directory:OrgInfo': [],
        },
      },
      rule,
    );
    expect(joinedEmpty).toEqual({ requirement: false, entitlementCandidates: [] });

    // Give both -> folds to true
    const full = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: {
          'actor:User': [{ id: 'u1', organizationId: 'o1' }],
          'directory:OrgInfo': [{ id: 'o1', slug: 'acme' }],
        },
      },
      rule,
    );
    expect(full).toEqual({ requirement: true, entitlementCandidates: [] });

    // Regression (Blocker #1): supplied ListCheck whose condition reads a joined supplied bridge (security:Posture)
    const empty = createPermissions();
    const deviceUser = [{ id: 'u1', devices: [{ id: 'd1', postureId: 'p1' }] }];
    const posturePartial = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: { 'actor:User': deviceUser },
      },
      'readByCompliantDevice',
    );
    for (const compliant of [true, false]) {
      const fullData = {
        'actor:User': deviceUser,
        'security:Posture': [{ id: 'p1', compliant }],
      };
      expect(evalRequirement(posturePartial.requirement, empty, fullData)).toBe(
        check(
          empty,
          { resource: 'db:Contact', record: { id: 'c1' }, bridgeData: fullData },
          'readByCompliantDevice',
        ),
      );
    }
    expect(
      admittedActors(
        {
          resource: 'db:Contact',
          record: { id: 'c1' },
          bridgeData: {
            'actor:User': deviceUser,
            'security:Posture': [{ id: 'p1', compliant: true }],
          },
        },
        'readByCompliantDevice',
      ),
    ).toEqual({ requirement: true, entitlementCandidates: [] });

    // Regression (Blocker #2): oneToMany joined bridge between supplied maps (actor:User -> security:Membership)
    const membershipPartial = admittedActors(
      {
        resource: 'db:Contact',
        record: { id: 'c1' },
        bridgeData: { 'actor:User': [{ id: 'u1' }] },
      },
      'readBySecurityMembership',
    );
    for (const role of ['admin', 'viewer']) {
      const fullData = {
        'actor:User': [{ id: 'u1' }],
        'security:Membership': [{ id: 'm1', userId: 'u1', role }],
      };
      expect(evalRequirement(membershipPartial.requirement, empty, fullData)).toBe(
        check(
          empty,
          { resource: 'db:Contact', record: { id: 'c1' }, bridgeData: fullData },
          'readBySecurityMembership',
        ),
      );
    }
  });

  test('record list field inside { rule } folds concretely and refuses unbound supplied reads inside it', () => {
    const contact = { id: 'c1', tags: ['vip', 'beta'] };
    const recordOnly = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        rule: {
          field: 'tags',
          operator: Operator.contains,
          value: 'vip',
        },
      },
    );
    expect(recordOnly).toEqual({ requirement: true, entitlementCandidates: [] });

    expect(() =>
      admittedActors(
        { resource: 'db:Contact', record: contact },
        {
          rule: {
            all: [
              { field: 'tags', operator: Operator.exists },
              {
                field: 'tags',
                operator: Operator.contains,
                path: 'actor:Token.integrationId',
              },
            ],
          },
        },
      ),
    ).toThrow(ReflectionRefusal);
  });

  test('DAG diamonds keep distinct anchor paths; hydrated data cycle throws ReflectionRefusal("cycle")', () => {
    const org = { id: 'o1', slug: 'acme' };
    const left = { id: 's-left', organizationId: 'o1', organization: org };
    const right = { id: 's-right', organizationId: 'o1', organization: org };
    const diamond = { id: 'd1', leftId: 's-left', rightId: 's-right', left, right };

    const res = admittedActors({ resource: 'db:Diamond', record: diamond }, 'read');
    const diamondCand = res.entitlementCandidates.find((c) => c.resource === 'db:Diamond');
    expect(diamondCand?.anchors).toEqual([
      { resource: 'db:Diamond', id: 'd1' },
      { resource: 'db:Space', id: 's-left', path: 'left' },
      { resource: 'db:Organization', id: 'o1', path: 'left.organization' },
      { resource: 'db:Space', id: 's-right', path: 'right' },
      { resource: 'db:Organization', id: 'o1', path: 'right.organization' },
    ]);

    // Same-resource pathed anchor (Space -> parent Space) is pruned per entitlementProblem, while
    // walking through parent to another resource (parent.organization) is kept.
    const parentSpace = { id: 's-parent', organizationId: 'o1', organization: org };
    const childSpace = { id: 's-child', parentId: 's-parent', parent: parentSpace };
    const childResult = admittedActors({ resource: 'db:Space', record: childSpace }, 'read');
    const childSpaceCand = childResult.entitlementCandidates.find((c) => c.resource === 'db:Space');
    expect(childSpaceCand?.anchors).toEqual([
      { resource: 'db:Space', id: 's-child' },
      { resource: 'db:Organization', id: 'o1', path: 'parent.organization' },
    ]);

    // Data cycle: spaceA.parent = spaceB, spaceB.parent = spaceA
    const spaceA: Row = { id: 'sa', parentId: 'sb' };
    const spaceB: Row = { id: 'sb', parentId: 'sa', parent: spaceA };
    spaceA.parent = spaceB;

    let caught: unknown;
    try {
      admittedActors({ resource: 'db:Space', record: spaceA }, 'read');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReflectionRefusal);
    expect((caught as ReflectionRefusal).code).toBe('cycle');
  });

  test('actor reflection preserves the organization and the reader check around an exclusion', () => {
    const empty = createPermissions();
    const additionalRules = {
      'db:Contact': {
        read: {
          all: [
            { rule: { field: 'organization.id', operator: Operator.equals, value: 'a' } },
            { rule: { field: 'actor:User.id', operator: Operator.equals, value: 'reader' } },
            {
              rule: {
                all: [
                  { field: 'visibility', operator: Operator.exists },
                  { field: 'visibility', operator: Operator.notEquals, value: 'private' },
                ],
              },
            },
          ],
        },
      },
    };
    for (const [organizationId, visibility, allowed] of [
      ['a', 'open', true],
      ['b', 'open', false],
      ['a', 'private', false],
      ['a', null, false],
      ['a', undefined, false],
    ] as const) {
      const record = {
        id: 'c',
        ownerModel: 'Organization',
        organizationId,
        organization: { id: organizationId },
        visibility,
      };
      const subject: Subject<Resource> = { resource: 'db:Contact', record, additionalRules };
      const { requirement } = admittedActors(subject, 'read');
      for (const id of ['reader', 'other']) {
        const bridgeData = { 'actor:User': [{ id }] };
        const expected = allowed && id === 'reader';
        expect(check(empty, { ...subject, bridgeData }, 'read')).toBe(expected);
        expect(evalRequirement(requirement, empty, bridgeData)).toBe(expected);
      }
    }
  });

  test('per-row permissionRules, factory + per-call additionalRules, and no cross-call leakage', () => {
    const org = { id: 'o1', slug: 'acme' };
    const contactWithRowRule = {
      id: 'c1',
      ownerModel: 'Organization',
      organizationId: 'o1',
      visibility: 'private',
      organization: org,
      permissionRules: {
        read: {
          rule: {
            field: 'actor:Token.ownerModel',
            operator: Operator.equals,
            value: 'Integration',
          },
        },
      },
    };

    const withFactoryAdditional = makeRebacAdmittedActors(schemaMap, {
      additionalRules: {
        'db:Organization': {
          read: { rule: { field: 'slug', operator: Operator.equals, value: 'open-org' } },
        },
      },
    });

    const res1 = withFactoryAdditional(
      {
        resource: 'db:Contact',
        record: contactWithRowRule,
        additionalRules: {
          'db:Contact': {
            read: {
              rule: { field: 'actor:User.id', operator: Operator.equals, value: 'u-special' },
            },
          },
        },
      },
      'read',
    );

    const checkWithAdditional = makeRebacCheck(schemaMap, {
      additionalRules: {
        'db:Organization': {
          read: { rule: { field: 'slug', operator: Operator.equals, value: 'open-org' } },
        },
      },
    });
    const empty = createPermissions();
    const subjectBase: Subject<Resource> = {
      resource: 'db:Contact',
      record: contactWithRowRule,
      additionalRules: {
        'db:Contact': {
          read: { rule: { field: 'actor:User.id', operator: Operator.equals, value: 'u-special' } },
        },
      },
    };
    const actorCases: Record<string, Row[]>[] = [
      { 'actor:Token': [{ ownerModel: 'Integration' }] },
      { 'actor:User': [{ id: 'u-special' }] },
      { 'actor:User': [{ id: 'u-other' }] },
    ];
    for (const actorData of actorCases) {
      expect(evalRequirement(res1.requirement, empty, actorData)).toBe(
        checkWithAdditional(empty, { ...subjectBase, bridgeData: actorData }, 'read'),
      );
    }

    // Second call on a different record must NOT leak candidates from call 1
    const res2 = withFactoryAdditional(
      { resource: 'db:Organization', record: { id: 'o2', slug: 'open-org' } },
      'read',
    );
    expect(res2).toEqual({ requirement: true, entitlementCandidates: [] });

    // Invalid stored row rule throws identically to makeRebacCheck
    const badContact = {
      id: 'c-bad',
      permissionRules: {
        read: { rule: { field: 'visibility', operator: Operator.notEquals, value: 'x' } },
      },
    };
    expect(() => admittedActors({ resource: 'db:Contact', record: badContact }, 'read')).toThrow();
  });

  test('symmetric equals flip also unlocks supplied-LHS equals in makeRebacAdmittedRecords', () => {
    const admittedRecords = makeRebacAdmittedRecords(schemaMap);
    const empty = createPermissions();

    const condition = admittedRecords(
      empty,
      {
        resource: 'db:Contact',
        bridgeData: { 'actor:Token': [{ integrationId: 'int-9' }] },
      },
      ruleFieldEqualsPath('actor:Token.integrationId', 'integrationId'),
    );

    expect(condition).toEqual({
      field: 'integrationId',
      operator: Operator.equals,
      value: 'int-9',
      caseInsensitive: false,
    });
    expect(withExactStrings(() => checkRule(condition, { integrationId: 'int-9' }) === true)).toBe(
      true,
    );
    expect(withExactStrings(() => checkRule(condition, { integrationId: 'INT-9' }) === true)).toBe(
      false,
    );

    // Non-equals supplied-LHS still refuses fail-closed
    expect(() =>
      admittedRecords(
        empty,
        {
          resource: 'db:Contact',
          bridgeData: { 'actor:Token': [{ integrationId: 'int-9' }] },
        },
        {
          rule: {
            all: [
              { field: 'actor:Token.integrationId', operator: Operator.exists },
              {
                field: 'actor:Token.integrationId',
                operator: Operator.startsWith,
                path: 'integrationId',
              },
            ],
          } as Condition,
        },
      ),
    ).toThrow(ReflectionRefusal);
  });

  test('ListCheck folds item conditions cleanly in admittedActors', () => {
    const space = { id: 's1', organizationId: 'o1', organization: { id: 'o1', slug: 'acme' } };
    const matchingGrant = {
      id: 'g1',
      contactId: 'c1',
      spaceId: 's1',
      expiresAt: new Date('2026-12-20T00:00:00Z'),
      space,
    };
    const contact = {
      id: 'c1',
      integrationId: 'int-42',
      spaceId: 's1',
      grants: [matchingGrant],
    };

    const result = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        rel: 'grants',
        arrayOperator: 'any',
        condition: {
          all: [
            { rule: { field: 'spaceId', operator: Operator.equals, value: 's1' } },
            { rel: 'space', action: 'own' },
          ],
        },
      },
    );
    expect(result.requirement).toEqual({
      grant: { resource: 'db:Space', action: 'own', id: 's1' },
    });
  });

  test('deduplicates nested requirements and applies absorption (A OR (A AND B) → A)', () => {
    const space = { id: 's1', organizationId: 'o1', organization: { id: 'o1', slug: 'acme' } };
    const contact = { id: 'c1', integrationId: 'int-42', spaceId: 's1', space };
    const actorIsUser = {
      rule: { field: 'actor:Acting.model', operator: Operator.equals, value: 'User' },
    };

    const result = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        any: [
          { rel: 'space', action: 'own' },
          { all: [{ rel: 'space', action: 'own' }, actorIsUser] },
          { all: [{ rel: 'space', action: 'own' }, actorIsUser] },
        ],
      },
    );
    // `{ rel: 'space', action: 'own' }` absorbs both `{ all: [..., actorIsUser] }` branches.
    expect(result.requirement).toEqual({
      grant: { resource: 'db:Space', action: 'own', id: 's1' },
    });
  });

  test('nested requirement deduplication is immune to comma/parenthesis delimiter collisions in IDs', () => {
    const spaceA = {
      id: 's1),all(G:a',
      organizationId: 'o1',
      organization: { id: 'o1', slug: 'acme' },
    };
    const contactA = { id: 'c1', spaceId: spaceA.id, space: spaceA };
    const actorIsUser = {
      rule: { field: 'actor:Acting.model', operator: Operator.equals, value: 'User' },
    };
    const actorIsToken = {
      rule: { field: 'actor:Acting.model', operator: Operator.equals, value: 'Token' },
    };

    const result = admittedActors(
      { resource: 'db:Contact', record: contactA },
      {
        any: [
          { all: [{ rel: 'space', action: 'own' }, actorIsUser] },
          { all: [{ rel: 'space', action: 'own' }, actorIsToken] },
        ],
      },
    );
    expect(result.requirement).toEqual({
      any: [
        {
          all: [
            { grant: { resource: 'db:Space', action: 'own', id: 's1),all(G:a' } },
            {
              rule: {
                field: 'actor:Acting.model',
                operator: Operator.equals,
                value: 'User',
                caseInsensitive: false,
              },
            },
          ],
        },
        {
          all: [
            { grant: { resource: 'db:Space', action: 'own', id: 's1),all(G:a' } },
            {
              rule: {
                field: 'actor:Acting.model',
                operator: Operator.equals,
                value: 'Token',
                caseInsensitive: false,
              },
            },
          ],
        },
      ],
    });
  });

  test('simplifies residual actor rules via json-rules simplifyCondition (merges membership and collapses contradictions)', () => {
    const space = { id: 's1', organizationId: 'o1', organization: { id: 'o1', slug: 'acme' } };
    const contact = { id: 'c1', integrationId: 'int-42', spaceId: 's1', space };

    const merged = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        any: [
          { rule: { field: 'actor:Acting.model', operator: Operator.equals, value: 'User' } },
          { rule: { field: 'actor:Acting.model', operator: Operator.equals, value: 'Token' } },
        ],
      },
    );
    expect(merged.requirement).toEqual({
      rule: {
        field: 'actor:Acting.model',
        operator: Operator.in,
        value: ['User', 'Token'],
        caseInsensitive: false,
      },
    });

    const impossible = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        all: [
          {
            rule: {
              field: 'actor:Acting.model',
              operator: Operator.equals,
              value: 'User',
              coerceType: 'String',
            },
          },
          {
            rule: {
              field: 'actor:Acting.model',
              operator: Operator.equals,
              value: 'Token',
              coerceType: 'String',
            },
          },
        ],
      },
    );
    expect(impossible.requirement).toBe(false);
    expect(impossible.entitlementCandidates).toEqual([]);

    const impossibleSuppliedList = admittedActors(
      { resource: 'db:Contact', record: contact },
      {
        rel: 'actor:User.devices',
        arrayOperator: 'any',
        condition: {
          all: [
            { rule: { field: 'trusted', operator: Operator.equals, value: true } },
            { rule: { field: 'trusted', operator: Operator.equals, value: false } },
          ],
        },
      },
    );
    expect(impossibleSuppliedList.requirement).toBe(false);
    expect(impossibleSuppliedList.entitlementCandidates).toEqual([]);
  });
});
