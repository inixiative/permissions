import { describe, expect, test } from 'bun:test';
import type { FieldEntry, FieldMap, ModelEntry } from '@inixiative/field-map';
import { engineGlobals } from '@inixiative/globals';
import {
  ArrayOperator,
  type Condition,
  check as checkRule,
  DateOperator,
  Operator,
  toPrisma,
} from '@inixiative/json-rules';
import {
  type ActionRule,
  type AdditionalRules,
  createPermissions,
  type InvalidStoredRule,
  makeKindRules,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  type PermixLike,
  type PolymorphismRegistry,
  ReflectionRefusal,
  type Row,
  ruleFieldEqualsPath,
  type SchemaMap,
} from '../index';

const strCol = { kind: 'scalar', type: 'String', isList: false, isRequired: true } as const;
const optStr = { kind: 'scalar', type: 'String', isList: false, isRequired: false } as const;
const intCol = { kind: 'scalar', type: 'Int', isList: false, isRequired: true } as const;
const dateCol = { kind: 'scalar', type: 'DateTime', isList: false, isRequired: true } as const;
const jsonCol = { kind: 'scalar', type: 'Json', isList: false, isRequired: false } as const;
const listStr = { kind: 'scalar', type: 'String', isList: true, isRequired: true } as const;
const relToOne = (type: string, from: string, to = 'id') => ({
  kind: 'object' as const,
  type,
  isList: false,
  isRequired: false,
  fromFields: [from],
  toFields: [to],
});
const relToMany = (type: string, down?: string[]) => ({
  kind: 'object' as const,
  type,
  isList: true,
  isRequired: false,
  ...(down ? { annotations: { permissions: { down } } } : {}),
});

const dbMap: FieldMap = {
  models: {
    User: {
      fields: {
        id: strCol,
        name: strCol,
      },
    },
    Space: {
      fields: {
        id: strCol,
        name: strCol,
        ownerId: strCol,
        parentId: optStr,
        parent: relToOne('Space', 'parentId'),
      },
    },
    Folder: {
      fields: {
        id: strCol,
        spaceId: optStr,
        parentId: optStr,
        space: relToOne('Space', 'spaceId'),
        parent: relToOne('Folder', 'parentId'),
      },
    },
    Document: {
      fields: {
        id: strCol,
        title: strCol,
        status: strCol,
        score: intCol,
        publishedAt: dateCol,
        content: jsonCol,
        tags: listStr,
        ownerId: optStr,
        authorId: optStr,
        ownerKind: strCol,
        userId: optStr,
        spaceId: optStr,
        folderId: optStr,
        user: relToOne('User', 'userId'),
        space: relToOne('Space', 'spaceId'),
        folder: relToOne('Folder', 'folderId'),
        collaborators: relToMany('Collaborator', ['user']),
      },
    },
    Collaborator: {
      fields: {
        id: strCol,
        documentId: strCol,
        userId: strCol,
        invitedById: optStr,
        role: strCol,
        document: relToOne('Document', 'documentId'),
        user: relToOne('User', 'userId'),
      },
    },
    NumericItem: {
      fields: {
        id: intCol,
        label: strCol,
      },
    },
    Contact: {
      fields: {
        id: strCol,
        name: strCol,
        spaceId: optStr,
        space: relToOne('Space', 'spaceId'),
        permissionRules: jsonCol,
      },
    },
  },
};

const actorMap: FieldMap = {
  models: {
    User: {
      fields: {
        id: strCol,
        role: strCol,
        cutoff: dateCol,
        allowedStatuses: listStr,
        devices: { kind: 'object', type: 'Device', isList: true, isRequired: false },
      },
    },
    Device: {
      fields: {
        id: strCol,
        trusted: { kind: 'scalar', type: 'Boolean', isList: false, isRequired: true },
      },
    },
  },
};

const externalMap: FieldMap = {
  models: {
    Ticket: {
      fields: {
        id: strCol,
        ownerId: strCol,
      },
    },
  },
};

const polymorphism: PolymorphismRegistry = {
  Document: {
    axes: [
      {
        field: 'ownerKind',
        fkMap: {
          USER: ['userId'],
          SPACE: ['spaceId'],
        },
      },
    ],
  },
};

const kindRules = makeKindRules({
  fieldMaps: { db: dbMap, actor: actorMap },
  polymorphismRegistries: { db: polymorphism },
});

const schemaMap: SchemaMap = {
  fieldMaps: { db: dbMap, actor: actorMap, ext: externalMap },
  polymorphismRegistries: { db: polymorphism },
  bridges: [
    {
      endpoints: [{ fieldMap: 'db' }, { fieldMap: 'actor', model: 'User' }],
      cardinality: 'oneToOne',
    },
    {
      endpoints: [
        { fieldMap: 'db', model: 'Document', on: 'id' },
        { fieldMap: 'ext', model: 'Ticket', on: 'id' },
      ],
      cardinality: 'oneToOne',
    },
  ],
  permissions: {
    'db:User': {
      actions: {
        read: ruleFieldEqualsPath('id', 'actor:User.id'),
      },
    },
    'db:Space': {
      actions: {
        own: ruleFieldEqualsPath('ownerId', 'actor:User.id'),
        read: 'own',
      },
    },
    'db:Folder': {
      actions: {
        read: { rel: 'space', action: 'read' },
        recursiveRead: {
          any: [
            { rel: 'space', action: 'read' },
            { rel: 'parent', action: 'recursiveRead' },
          ],
        },
      },
    },
    'db:Collaborator': {
      actions: {
        read: ruleFieldEqualsPath('userId', 'actor:User.id'),
        sameAuthor: {
          rule: {
            all: [
              { field: 'userId', operator: Operator.exists },
              { field: 'userId', operator: Operator.equals, path: 'invitedById' },
            ],
          },
        },
      },
    },
    'db:Document': {
      actions: {
        read: {
          any: [
            ruleFieldEqualsPath('ownerId', 'actor:User.id'),
            kindRules.ruleActionThroughEachKind('db:Document', 'ownerKind', 'read'),
            { rel: 'space', action: 'read' },
            { rel: 'folder', action: 'read' },
            {
              rel: 'collaborators',
              arrayOperator: ArrayOperator.any,
              condition: 'read',
            },
          ],
        },
        readViaSpace: { rel: 'space', action: 'read' },
        readViaBridge: { rel: 'ext:Ticket', action: 'read' },
        readWithComparators: {
          any: [
            {
              rule: {
                all: [
                  { field: 'score', operator: Operator.greaterThan, value: 10 },
                  { field: 'title', operator: Operator.startsWith, value: 'Spec' },
                  { field: 'title', operator: Operator.contains, value: 'Auth' },
                  { field: 'content.role', operator: Operator.equals, value: 'editor' },
                ],
              },
            },
            {
              rule: {
                all: [
                  { field: 'publishedAt', operator: Operator.exists },
                  {
                    field: 'publishedAt',
                    dateOperator: DateOperator.after,
                    path: 'actor:User.cutoff',
                  },
                ],
              },
            },
            {
              rule: {
                all: [
                  { field: 'status', operator: Operator.exists },
                  {
                    field: 'status',
                    operator: Operator.in,
                    path: 'actor:User.allowedStatuses',
                  },
                ],
              },
            },
            {
              rule: {
                field: 'tags',
                operator: Operator.contains,
                value: 'featured',
              },
            },
          ],
        },
        readTrustedDevice: {
          rel: 'actor:User.devices',
          arrayOperator: ArrayOperator.any,
          condition: { rule: { field: 'trusted', operator: Operator.equals, value: true } },
        },
        readSelfInvitedCollab: {
          rel: 'collaborators',
          arrayOperator: ArrayOperator.any,
          condition: 'sameAuthor',
        },
      },
    },
    'db:NumericItem': {
      actions: {
        read: false,
      },
    },
    'db:Contact': {
      actions: {
        operate: false,
        read: false,
        both: { all: ['partA', 'partB'] },
        partA: false,
        partB: false,
      },
    },
    'ext:Ticket': {
      actions: {
        read: { rule: { field: 'ownerId', operator: Operator.equals, value: 'u1' } },
      },
    },
  },
};

const check = makeRebacCheck(schemaMap);
const admitted = makeRebacAdmittedRecords(schemaMap);

const assertParity = (
  permix: PermixLike,
  resource: string,
  actionOrRule: Parameters<typeof admitted>[2],
  rows: Row[],
  options: {
    bridgeData?: Record<string, Row[]>;
    additionalRules?: AdditionalRules;
    rowRuleShapes?: Partial<Record<string, readonly Record<string, ActionRule>[]>>;
    compilePrisma?: boolean;
  } = {},
): Condition => {
  const cond = admitted(
    permix,
    {
      resource,
      ...(options.bridgeData ? { bridgeData: options.bridgeData } : {}),
      ...(options.additionalRules ? { additionalRules: options.additionalRules } : {}),
      ...(options.rowRuleShapes ? { rowRuleShapes: options.rowRuleShapes } : {}),
    },
    actionOrRule,
  );
  // Differential check under ambient caseInsensitive: true & fuzzy: true to verify exact-string stamping.
  engineGlobals.with(
    { 'jsonRules.string.caseInsensitive': true, 'jsonRules.string.fuzzy': true },
    () => {
      for (const row of rows) {
        const expected = check(
          permix,
          {
            resource,
            record: row,
            ...(options.bridgeData ? { bridgeData: options.bridgeData } : {}),
            ...(options.additionalRules ? { additionalRules: options.additionalRules } : {}),
          },
          actionOrRule,
        );
        const actual = checkRule(cond, row) === true;
        expect(actual).toBe(expected);
      }
      if (options.compilePrisma !== false) {
        const model = resource.split(':')[1] as string;
        const plan = toPrisma(cond, { map: dbMap, model });
        expect(plan).toBeDefined();
      }
    },
  );
  return cond;
};

describe('makeRebacAdmittedRecords', () => {
  test('parity across direct grants, colon IDs, polymorphic rel, diamonds, lists, and exact strings', async () => {
    const p = createPermissions();
    await p.setup([
      { resource: 'db:Document', id: 'doc:special:1', actions: { read: true } },
      { resource: 'db:Space', id: 's-granted', actions: { read: true } },
    ]);
    const bridgeData = { 'actor:User': [{ id: 'u1', role: 'member' }] };
    const rows: Row[] = [
      // Direct grant with colons
      {
        id: 'doc:special:1',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        collaborators: [],
      },
      // Wrong case on direct grant ID (must fail even under ambient caseInsensitive: true)
      {
        id: 'DOC:SPECIAL:1',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        collaborators: [],
      },
      // Owner match
      {
        id: 'd2',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerId: 'u1',
        ownerKind: 'SPACE',
        collaborators: [],
      },
      // Owner mismatch by case
      {
        id: 'd2b',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerId: 'U1',
        ownerKind: 'SPACE',
        collaborators: [],
      },
      // Granted space via direct space hop
      {
        id: 'd3',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        spaceId: 's-granted',
        space: { id: 's-granted', name: 'S', ownerId: 'other' },
        collaborators: [],
      },
      // Owned space via folder.space diamond hop
      {
        id: 'd4',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        folderId: 'f1',
        folder: {
          id: 'f1',
          spaceId: 's-owned',
          space: { id: 's-owned', name: 'S2', ownerId: 'u1' },
        },
        collaborators: [],
      },
      // Polymorphic USER owner
      {
        id: 'd5',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'USER',
        userId: 'u1',
        user: { id: 'u1', name: 'A' },
        collaborators: [],
      },
      // Polymorphic wrong kind even with user present
      {
        id: 'd5b',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        userId: 'u1',
        user: { id: 'u1', name: 'A' },
        collaborators: [],
      },
      // Collaborator list arm
      {
        id: 'd6',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        collaborators: [{ id: 'c1', documentId: 'd6', userId: 'u1', role: 'viewer' }],
      },
      // Stranger
      {
        id: 'd7',
        title: 'T',
        status: 'draft',
        score: 0,
        publishedAt: new Date(),
        ownerKind: 'SPACE',
        collaborators: [{ id: 'c2', documentId: 'd7', userId: 'u2', role: 'viewer' }],
      },
    ];
    assertParity(p, 'db:Document', 'read', rows, { bridgeData });
  });

  test('an entitlement exclusion requires the field, the anchor and a live owner in checks and reflected records', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Document', actions: { readViaSpace: true } });
    const holder = createPermissions();
    const base = { id: 'd', ownerKind: 'SPACE', spaceId: 's1', space: { id: 's1' } };
    const rows = [
      base,
      { ...base, authorId: null },
      { ...base, authorId: 'a' },
      { ...base, authorId: 'A' },
      { ...base, authorId: 'b', spaceId: 's2', space: { id: 's2' } },
    ];
    for (const exclusion of [
      { operator: Operator.notEquals, value: 'a' },
      { operator: Operator.notIn, value: ['a', 'c'] },
    ]) {
      await holder.setup(
        {
          resource: 'db:Document',
          actions: { readViaSpace: true },
          anchor: { resource: 'db:Space', path: 'space', id: 's1' },
          where: {
            all: [
              { field: 'authorId', ...exclusion },
              { field: 'authorId', operator: Operator.exists },
            ],
          },
        },
        { owner, replace: true },
      );
      const cond = assertParity(holder, 'db:Document', 'readViaSpace', rows);
      expect(rows.map((row) => checkRule(cond, row) === true)).toEqual([
        false,
        false,
        false,
        true,
        false,
      ]);
    }
    await owner.setup([], { replace: true });
    const revoked = assertParity(holder, 'db:Document', 'readViaSpace', rows);
    expect(rows.some((row) => checkRule(revoked, row) === true)).toBe(false);
  });

  test('polymorphic { rel } does NOT enforce relation.kinds, while polymorphic entitlement anchor.path DOES', async () => {
    const p = createPermissions();
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Document', actions: { readViaSpace: true } });
    await p.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Space', id: 's1', path: 'space' },
        actions: { readViaSpace: true },
      },
      { owner },
    );

    const rows: Row[] = [
      // space present AND ownerKind === 'SPACE' → admitted by entitlement
      { id: 'd1', ownerKind: 'SPACE', spaceId: 's1', space: { id: 's1', ownerId: 'other' } },
      // space present BUT ownerKind === 'USER' → NOT admitted by entitlement, IS admitted if space.read holds directly!
      { id: 'd2', ownerKind: 'USER', spaceId: 's1', space: { id: 's1', ownerId: 'other' } },
      // space present, ownerKind === 'USER', AND actor owns space → admitted by `{ rel: 'space', action: 'read' }`!
      { id: 'd3', ownerKind: 'USER', spaceId: 's2', space: { id: 's2', ownerId: 'u1' } },
    ];
    const cond = assertParity(p, 'db:Document', 'readViaSpace', rows, {
      bridgeData: { 'actor:User': [{ id: 'u1', role: 'member' }] },
    });
    // Explicitly assert d2 is false and d3 is true.
    expect(checkRule(cond, rows[0] as Row)).toBe(true);
    expect(checkRule(cond, rows[1] as Row)).not.toBe(true);
    expect(checkRule(cond, rows[2] as Row)).toBe(true);
  });

  test('supports numeric, string, date, Json-path, supplied-list, and scalar-list comparators with zero allowlists', async () => {
    const p = createPermissions();
    const cutoff = new Date('2026-06-01T00:00:00Z');
    const bridgeData = {
      'actor:User': [
        {
          id: 'u1',
          role: 'admin',
          cutoff,
          allowedStatuses: ['published', 'archived'],
          devices: [{ id: 'dev1', trusted: true }],
        },
      ],
    };
    const rows: Row[] = [
      {
        id: '1',
        title: 'Spec: Auth',
        status: 'draft',
        score: 20,
        publishedAt: new Date('2025-01-01Z'),
        content: { role: 'editor' },
        tags: [],
      },
      // Case-sensitive startsWith / contains must not match lowercase
      {
        id: '2',
        title: 'spec: auth',
        status: 'draft',
        score: 20,
        publishedAt: new Date('2025-01-01Z'),
        content: { role: 'editor' },
        tags: [],
      },
      // Date after supplied cutoff
      {
        id: '3',
        title: 'Other',
        status: 'draft',
        score: 1,
        publishedAt: new Date('2026-07-01Z'),
        content: {},
        tags: [],
      },
      // Status in supplied array
      {
        id: '4',
        title: 'Other',
        status: 'archived',
        score: 1,
        publishedAt: new Date('2025-01-01Z'),
        content: {},
        tags: [],
      },
      // Scalar list tags
      {
        id: '5',
        title: 'Other',
        status: 'draft',
        score: 1,
        publishedAt: new Date('2025-01-01Z'),
        content: {},
        tags: ['featured'],
      },
      // None
      {
        id: '6',
        title: 'Other',
        status: 'draft',
        score: 1,
        publishedAt: new Date('2025-01-01Z'),
        content: { role: 'viewer' },
        tags: ['plain'],
      },
    ];
    assertParity(p, 'db:Document', 'readWithComparators', rows, { bridgeData });

    // Supplied list arm folds to a constant boolean.
    expect(admitted(p, { resource: 'db:Document', bridgeData }, 'readTrustedDevice')).toBe(true);
    expect(
      admitted(
        p,
        {
          resource: 'db:Document',
          bridgeData: { 'actor:User': [{ id: 'u1', devices: [{ id: 'dev1', trusted: false }] }] },
        },
        'readTrustedDevice',
      ),
    ).toBe(false);
  });

  test('rewrites value-side paths inside ListCheck to $.element scope so check, toPrisma, and outer prefixing agree', async () => {
    const p = createPermissions();
    const rows: Row[] = [
      {
        id: 'd1',
        userId: 'root-user',
        invitedById: 'root-user',
        collaborators: [
          { id: 'c1', documentId: 'd1', userId: 'u-a', invitedById: 'u-a', role: 'x' },
        ],
      },
      {
        id: 'd2',
        userId: 'u-a',
        invitedById: 'u-a',
        // Item's invitedById differs from item's userId, even though root's invitedById === 'u-a'!
        collaborators: [
          { id: 'c2', documentId: 'd2', userId: 'u-a', invitedById: 'u-b', role: 'x' },
        ],
      },
    ];
    const cond = assertParity(p, 'db:Document', 'readSelfInvitedCollab', rows);
    expect(checkRule(cond, rows[0] as Row)).toBe(true);
    expect(checkRule(cond, rows[1] as Row)).not.toBe(true);
  });

  test('non-String idField columns do not match string grants and keep parity with check', async () => {
    const p = createPermissions();
    await p.setup([
      { resource: 'db:NumericItem', id: '42', actions: { read: true } },
      { resource: 'db:NumericItem', id: '042', actions: { read: true } },
      { resource: 'db:NumericItem', id: 'not-a-number', actions: { read: true } },
    ]);
    const rows: Row[] = [
      { id: 42, label: 'a' },
      { id: 43, label: 'b' },
    ];
    const cond = assertParity(p, 'db:NumericItem', 'read', rows);
    expect(cond).toBe(false);

    const specialMap: SchemaMap = {
      fieldMaps: {
        db: {
          models: {
            BigEvent: {
              fields: {
                id: { kind: 'scalar', type: 'BigInt', isList: false, isRequired: true },
              },
            },
            DecItem: {
              fields: {
                id: { kind: 'scalar', type: 'Decimal', isList: false, isRequired: true },
              },
            },
          },
        },
      },
      permissions: {
        'db:BigEvent': { actions: { read: false } },
        'db:DecItem': { actions: { read: false } },
      },
    };
    const specialAdmitted = makeRebacAdmittedRecords(specialMap);
    const specialCheck = makeRebacCheck(specialMap);
    const specialPermix = createPermissions();
    await specialPermix.setup([
      { resource: 'db:BigEvent', id: '9007199254740993', actions: { read: true } },
      { resource: 'db:DecItem', id: '12.34', actions: { read: true } },
    ]);
    expect(specialAdmitted(specialPermix, { resource: 'db:BigEvent' }, 'read')).toBe(false);
    expect(
      specialCheck(
        specialPermix,
        { resource: 'db:BigEvent', record: { id: 9007199254740993n } },
        'read',
      ),
    ).toBe(false);
    expect(specialAdmitted(specialPermix, { resource: 'db:DecItem' }, 'read')).toBe(false);
    expect(
      specialCheck(specialPermix, { resource: 'db:DecItem', record: { id: 12.34 } }, 'read'),
    ).toBe(false);
  });

  test('entitlements: where out-of-lens self-relation denies, owner loops cut off to false, diamond memoization stays exact', async () => {
    const alice = createPermissions();
    const bob = createPermissions();
    await bob.setup({ resource: 'db:Space', id: 's-bob', actions: { read: true } });

    // Mutual entitlements between alice and bob on db:Space.read (same-row owner loop).
    await alice.setup(
      {
        resource: 'db:Space',
        anchor: { resource: 'db:Space', id: 's-loop' },
        actions: { read: true },
      },
      { owner: bob },
    );
    await bob.setup(
      {
        resource: 'db:Space',
        anchor: { resource: 'db:Space', id: 's-loop' },
        actions: { read: true },
      },
      { owner: alice },
    );

    const spaceRows: Row[] = [
      { id: 's-loop', name: 'Loop', ownerId: 'other' },
      { id: 's-bob', name: 'Bob', ownerId: 'other' },
    ];
    // Must not throw cycle; owner loop cuts off to false!
    assertParity(alice, 'db:Space', 'read', spaceRows);

    // Entitlement whose `where` revisits a model (`space.parent.id`) is outside the lens → false.
    const charlie = createPermissions();
    const admin = createPermissions();
    admin.setSuperadmin(true);
    await charlie.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Space', id: 's1', path: 'space' },
        where: { field: 'space.parent.id', operator: Operator.equals, value: 's0' },
        actions: { read: true },
      },
      { owner: admin },
    );
    const docRows: Row[] = [
      {
        id: 'd1',
        ownerKind: 'SPACE',
        spaceId: 's1',
        space: {
          id: 's1',
          ownerId: 'other',
          parentId: 's0',
          parent: { id: 's0', ownerId: 'other' },
        },
        collaborators: [],
      },
    ];
    assertParity(charlie, 'db:Document', 'read', docRows);
  });

  test('fail-closed refusals: opaque permix, callback grant, row permissionRules, cross-source bridge, recursion, getter/non-enum', async () => {
    // Opaque permix
    const opaque: PermixLike = { check: () => false };
    expect(() => admitted(opaque, { resource: 'db:Space' }, 'read')).toThrow(ReflectionRefusal);
    try {
      admitted(opaque, { resource: 'db:Space' }, 'read');
    } catch (err) {
      expect((err as ReflectionRefusal).code).toBe('opaque_permix');
    }

    // Callback grant
    const withCallback = createPermissions();
    await withCallback.setup({ resource: 'db:Space', actions: { read: () => true } });
    try {
      admitted(withCallback, { resource: 'db:Space' }, 'read');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('callback_grant');
    }

    // permix 'all' / 'any' action semantics: callback on any action refuses without executing it;
    // regular 'read' action ignores an unrelated 'all' callback.
    let invoked = 0;
    const mixedCallback = createPermissions();
    await mixedCallback.setup({
      resource: 'db:Space',
      actions: {
        read: true,
        all: () => {
          invoked++;
          return false;
        },
      },
    });
    expect(admitted(mixedCallback, { resource: 'db:Space' }, 'read')).toBe(true);
    expect(invoked).toBe(0);
    try {
      admitted(mixedCallback, { resource: 'db:Space' }, 'any');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('callback_grant');
      expect(invoked).toBe(0);
    }

    // Row permissionRules (db:Contact) — refused unless superadmin or resource-wide grant
    const plain = createPermissions();
    try {
      admitted(plain, { resource: 'db:Contact' }, 'read');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('row_permission_rules');
    }
    const allContacts = createPermissions();
    await allContacts.setup({ resource: 'db:Contact', actions: { read: true } });
    expect(admitted(allContacts, { resource: 'db:Contact' }, 'read')).toBe(true);

    // Cross-source joined bridge
    try {
      admitted(plain, { resource: 'db:Document' }, 'readViaBridge');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('cross_source_bridge');
    }

    // Recursive relation cycle
    try {
      admitted(plain, { resource: 'db:Folder' }, 'recursiveRead');
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('cycle');
    }

    // Flipping getter on condition property is refused instead of leaking through mapCondition
    let calls = 0;
    const tricky: Record<string, unknown> = {
      field: 'title',
      operator: Operator.equals,
      value: 'hello',
    };
    Object.defineProperty(tricky, 'caseInsensitive', {
      enumerable: true,
      get: () => {
        calls++;
        return calls > 4;
      },
    });
    try {
      admitted(plain, { resource: 'db:Document' }, { rule: tricky as unknown as Condition });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('unsupported_condition');
    }

    // Flipping getter on an array element is also refused
    const trickyValues: unknown[] = [];
    let arrayCalls = 0;
    Object.defineProperty(trickyValues, '0', {
      enumerable: true,
      get: () => (++arrayCalls > 2 ? 'published' : 'draft'),
    });
    try {
      admitted(
        plain,
        { resource: 'db:Document' },
        { rule: { field: 'status', operator: Operator.in, value: trickyValues as string[] } },
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('unsupported_condition');
    }

    // Non-enumerable hidden property is refused
    const hidden: Record<string, unknown> = {
      field: 'title',
      operator: Operator.equals,
      value: 'hello',
    };
    Object.defineProperty(hidden, 'coerceType', { enumerable: false, value: 'Int' });
    try {
      admitted(plain, { resource: 'db:Document' }, { rule: hidden as unknown as Condition });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ReflectionRefusal);
      expect((err as ReflectionRefusal).code).toBe('unsupported_condition');
    }

    // Non-enumerable entry on additionalRules throws TypeError
    const sneakyAdditional: Record<string, unknown> = {};
    Object.defineProperty(sneakyAdditional, 'db:Document', {
      enumerable: false,
      value: { read: true },
    });
    expect(() =>
      admitted(
        plain,
        { resource: 'db:Document', additionalRules: sneakyAdditional as AdditionalRules },
        'read',
      ),
    ).toThrow(TypeError);
  });

  test('RegExp literals in Operator.matches reflect cleanly and match check', () => {
    const plain = createPermissions();
    const rows: Row[] = [
      { id: '1', title: 'Spec: Auth' },
      { id: '2', title: 'spec: auth' },
      { id: '3', title: 'Other' },
    ];
    assertParity(
      plain,
      'db:Document',
      { rule: { field: 'title', operator: Operator.matches, value: /^Spec/i } },
      rows,
      { compilePrisma: false },
    );
  });

  test('enforces ListCheck down boundaries identically across check and admittedRecords for additionalRules and entitlements', async () => {
    const plain = createPermissions();
    const admin = createPermissions();
    admin.setSuperadmin(true);

    // Hydrated item carries only declared down relations (`user`), never undeclared `document`.
    // Per B1, an `any` combining an in-down arm and an out-of-down arm keeps the in-down arm,
    // while an out-of-down-only arm evaluates to false on both check and admittedRecords.
    const hydratedRow: Row = {
      id: 'd1',
      title: 'Secret',
      ownerKind: 'SPACE',
      collaborators: [
        {
          id: 'c1',
          documentId: 'd1',
          userId: 'other',
          role: 'viewer',
          user: { id: 'other', name: 'Alice' },
        },
      ],
    };
    const outOfDownRule: AdditionalRules = {
      'db:Collaborator': {
        read: { rule: { field: 'document.title', operator: Operator.equals, value: 'Secret' } },
      },
    };
    const condition = assertParity(plain, 'db:Document', 'read', [hydratedRow], {
      additionalRules: outOfDownRule,
    });
    expect(checkRule(condition, hydratedRow)).not.toBe(true);

    // Out-of-down entitlement anchor.path and where under collaborators deny; mixed `any` keeps in-down arm.
    const withOutOfDownEnt = createPermissions();
    await withOutOfDownEnt.setup(
      [
        {
          resource: 'db:Collaborator',
          anchor: { resource: 'db:Document', id: 'd1', path: 'document' },
          actions: { read: true },
        },
        {
          resource: 'db:Collaborator',
          anchor: { resource: 'db:Collaborator', id: 'c1' },
          where: { field: 'document.title', operator: Operator.equals, value: 'Secret' },
          actions: { read: true },
        },
      ],
      { owner: admin },
    );
    const entCondition = assertParity(withOutOfDownEnt, 'db:Document', 'read', [hydratedRow]);
    expect(checkRule(entCondition, hydratedRow)).not.toBe(true);

    const withMixedEnt = createPermissions();
    await withMixedEnt.setup(
      {
        resource: 'db:Collaborator',
        anchor: { resource: 'db:Collaborator', id: 'c1' },
        where: {
          any: [
            { field: 'user.name', operator: Operator.equals, value: 'Alice' },
            { field: 'document.title', operator: Operator.equals, value: 'Secret' },
          ],
        },
        actions: { read: true },
      },
      { owner: admin },
    );
    const mixedCondition = assertParity(withMixedEnt, 'db:Document', 'read', [hydratedRow]);
    expect(checkRule(mixedCondition, hydratedRow)).toBe(true);
  });

  test('permix.setup keeps concurrent setup grants and does not mutate on validation failure', async () => {
    const concurrent = createPermissions();
    await Promise.all([
      concurrent.setup({ resource: 'db:Space', id: 's1', actions: { manage: true } }),
      concurrent.setup({ resource: 'db:Space', id: 's2', actions: { manage: true } }),
    ]);
    expect(admitted(concurrent, { resource: 'db:Space' }, 'manage')).toEqual({
      field: 'id',
      operator: Operator.in,
      value: ['s1', 's2'],
      caseInsensitive: false,
    });

    const validated = createPermissions();
    await validated.setup({ resource: 'db:Space', id: 's1', actions: { manage: true } });
    await expect(
      validated.setup([
        { resource: 'db:Space', id: 's2', actions: { manage: true } },
        {
          resource: 'db:Space',
          anchor: { resource: 'db:Space', id: 's2' },
          actions: { manage: true },
        },
      ]),
    ).rejects.toThrow('an entry with `anchor` needs setup');
    expect(admitted(validated, { resource: 'db:Space' }, 'manage')).toEqual({
      field: 'id',
      operator: Operator.equals,
      value: 's1',
      caseInsensitive: false,
    });
  });

  test('reflects diamond DAGs cleanly without false cycle refusal', async () => {
    // 6-level diamond (2^6 = 64 paths) reflects cleanly without mistaking shared nodes for cycles.
    const models: Record<string, ModelEntry> = {};
    const perms: SchemaMap['permissions'] = {};
    for (let i = 0; i <= 6; i++) {
      const fields: Record<string, FieldEntry> = {
        id: strCol,
        ...(i > 0
          ? {
              leftId: optStr,
              rightId: optStr,
              left: relToOne(`D${i - 1}`, 'leftId'),
              right: relToOne(`D${i - 1}`, 'rightId'),
            }
          : {}),
      };
      models[`D${i}`] = { fields };
      perms[`db:D${i}`] = {
        actions: {
          read:
            i === 0
              ? false
              : {
                  any: [
                    { rel: 'left', action: 'read' },
                    { rel: 'right', action: 'read' },
                  ],
                },
        },
      };
    }
    const diamondMap: SchemaMap = {
      fieldMaps: { db: { models } },
      permissions: perms,
    };
    const diamondAdmitted = makeRebacAdmittedRecords(diamondMap);
    const p = createPermissions();
    await p.setup({ resource: 'db:D0', id: 'root', actions: { read: true } });
    const condition = diamondAdmitted(p, { resource: 'db:D6' }, 'read');
    let node: Row = { id: 'root' };
    for (let i = 1; i <= 6; i++) node = { id: `n${i}`, leftId: node.id, left: node };
    expect(checkRule(condition, node)).toBe(true);
    expect(checkRule(condition, { id: 'orphan' })).not.toBe(true);
  });

  test('only the row holding a guarded exclusion grants access, with its compared column present', () => {
    const viewer = createPermissions();
    const shape = {
      read: {
        rule: {
          all: [
            { field: 'name', operator: Operator.exists },
            { field: 'name', operator: Operator.notIn, value: ['Private', 'Internal'] },
          ],
        },
      },
    };
    const rows = [
      { id: '1', name: 'Open', permissionRules: shape },
      { id: '2', name: 'Private', permissionRules: shape },
      { id: '3', permissionRules: shape },
      { id: '4', name: null, permissionRules: shape },
      { id: '5', name: 'Open', permissionRules: null },
    ];
    const condition = assertParity(viewer, 'db:Contact', 'read', rows, {
      rowRuleShapes: { 'db:Contact': [shape] },
    });
    expect(rows.map((row) => checkRule(condition, row) === true)).toEqual([
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  test('rowRuleShapes reflects per-row permissionRules cleanly, pins shapes across delegations, and compiles to Prisma', async () => {
    const p = createPermissions();
    await p.setup({ resource: 'db:Space', id: 's-open', actions: { read: true } });
    const bridgeData = { 'actor:User': [{ id: 'u1', role: 'partner' }] };

    // Empty rowRuleShapes reflects schema-only without refusing.
    expect(
      admitted(
        p,
        { resource: 'db:Contact', bridgeData, rowRuleShapes: { 'db:Contact': [] } },
        'read',
      ),
    ).toBe(false);

    // Distinct shapes: public, actor-attribute, relation walk, and cross-action delegation.
    const shapePublic: Record<string, ActionRule> = { read: { all: [] } };
    const shapePartner: Record<string, ActionRule> = {
      read: { rule: { field: 'actor:User.role', operator: Operator.equals, value: 'partner' } },
    };
    const shapeViaSpace: Record<string, ActionRule> = {
      read: { rel: 'space', action: 'read' },
    };
    const shapeDelegateRead: Record<string, ActionRule> = { read: 'operate' };
    const shapeDelegateOperate: Record<string, ActionRule> = { operate: 'read' };
    const shapes = [
      shapePublic,
      shapePartner,
      shapeViaSpace,
      shapeDelegateRead,
      shapeDelegateOperate,
    ];

    const rows: Row[] = [
      { id: 'c1', name: 'Public', permissionRules: shapePublic },
      { id: 'c2', name: 'Partner', permissionRules: shapePartner },
      {
        id: 'c3',
        name: 'ViaSpaceMatch',
        spaceId: 's-open',
        space: { id: 's-open', ownerId: 'other' },
        permissionRules: shapeViaSpace,
      },
      {
        id: 'c4',
        name: 'ViaSpaceMiss',
        spaceId: 's-closed',
        space: { id: 's-closed', ownerId: 'other' },
        permissionRules: shapeViaSpace,
      },
      // Cross-shape non-cycle: row c5 has read->operate, row c6 has operate->read; neither is a cycle!
      { id: 'c5', name: 'ReadToOperate', permissionRules: shapeDelegateRead },
      { id: 'c6', name: 'OperateToRead', permissionRules: shapeDelegateOperate },
      { id: 'c7', name: 'None', permissionRules: null },
    ];

    const condition = assertParity(p, 'db:Contact', 'read', rows, {
      bridgeData,
      rowRuleShapes: { 'db:Contact': shapes },
    });
    expect(checkRule(condition, rows[0] as Row)).toBe(true);
    expect(checkRule(condition, rows[1] as Row)).toBe(true);
    expect(checkRule(condition, rows[2] as Row)).toBe(true);
    expect(checkRule(condition, rows[3] as Row)).not.toBe(true);
    expect(checkRule(condition, rows[4] as Row)).not.toBe(true);
    expect(checkRule(condition, rows[5] as Row)).not.toBe(true);
    expect(checkRule(condition, rows[6] as Row)).not.toBe(true);

    // Conjunction `both: { all: ['partA', 'partB'] }` cannot mix two distinct rows' shapes.
    const shapeA: Record<string, ActionRule> = { partA: true };
    const shapeB: Record<string, ActionRule> = { partB: true };
    const shapeAB: Record<string, ActionRule> = { partA: true, partB: true };
    const conjRows: Row[] = [
      { id: 'j1', name: 'OnlyA', permissionRules: shapeA },
      { id: 'j2', name: 'OnlyB', permissionRules: shapeB },
      { id: 'j3', name: 'Both', permissionRules: shapeAB },
    ];
    const conjCondition = assertParity(p, 'db:Contact', 'both', conjRows, {
      rowRuleShapes: { 'db:Contact': [shapeA, shapeB, shapeAB] },
    });
    expect(checkRule(conjCondition, conjRows[0] as Row)).not.toBe(true);
    expect(checkRule(conjCondition, conjRows[1] as Row)).not.toBe(true);
    expect(checkRule(conjCondition, conjRows[2] as Row)).toBe(true);

    // Malformed, non-JSON, getter, Symbol, or custom-Array rowRuleShapes throw TypeError eagerly.
    expect(() =>
      admitted(
        p,
        { resource: 'db:Contact', rowRuleShapes: { 'db:Contact': 'bad' as never } },
        'read',
      ),
    ).toThrow(TypeError);
    expect(() =>
      admitted(
        p,
        {
          resource: 'db:Contact',
          rowRuleShapes: { 'db:Contact': [{ read: true, extra: undefined as never }] },
        },
        'read',
      ),
    ).toThrow(TypeError);
    expect(() =>
      admitted(
        p,
        {
          resource: 'db:Contact',
          rowRuleShapes: {
            'db:Contact': [
              { read: { rule: { field: 'name', operator: Operator.matches, value: /^a/ } } },
            ],
          },
        },
        'read',
      ),
    ).toThrow(TypeError);
    const evilShapes: Record<string, ActionRule>[] = [{ read: false }];
    Object.defineProperty(evilShapes, 'map', { enumerable: false, value: () => [true] });
    expect(() =>
      admitted(p, { resource: 'db:Contact', rowRuleShapes: { 'db:Contact': evilShapes } }, 'read'),
    ).toThrow(TypeError);
    const nestedGetterShape: Record<string, unknown> = { read: {} };
    let getterReads = 0;
    Object.defineProperty(nestedGetterShape.read as object, 'rule', {
      enumerable: true,
      get: () =>
        ++getterReads > 2 ? true : { field: 'name', operator: Operator.equals, value: 'ok' },
    });
    expect(() =>
      admitted(
        p,
        {
          resource: 'db:Contact',
          rowRuleShapes: { 'db:Contact': [nestedGetterShape as Record<string, ActionRule>] },
        },
        'read',
      ),
    ).toThrow(TypeError);

    // Caller mutating `shape` after reflection does not mutate the returned guard condition.
    const mutableShape: Record<string, ActionRule> = { read: { all: [] } };
    const snapshotted = admitted(
      p,
      { resource: 'db:Contact', rowRuleShapes: { 'db:Contact': [mutableShape] } },
      'read',
    );
    mutableShape.read = false;
    expect(
      checkRule(snapshotted, { id: 'c1', name: 'A', permissionRules: { read: { all: [] } } }),
    ).toBe(true);
  });

  test('rowRuleShapes works through relation hops, list arms, additionalRules cycle checks, and dedupes quarantine callbacks', async () => {
    const hopMap: SchemaMap = {
      fieldMaps: {
        db: {
          models: {
            Owner: {
              fields: {
                id: strCol,
                primaryContactId: optStr,
                primaryContact: relToOne('Contact', 'primaryContactId'),
                contacts: relToMany('Contact', []),
              },
            },
            Contact: {
              fields: {
                id: strCol,
                ownerId: optStr,
                name: strCol,
                permissionRules: jsonCol,
                owner: relToOne('Owner', 'ownerId'),
              },
            },
          },
        },
      },
      permissions: {
        'db:Owner': {
          actions: {
            readViaPrimary: { rel: 'primaryContact', action: 'read' },
            readViaList: { rel: 'contacts', arrayOperator: ArrayOperator.any, condition: 'read' },
          },
        },
        'db:Contact': {
          actions: {
            read: false,
            operate: false,
          },
        },
      },
    };
    const hopCheck = makeRebacCheck(hopMap);
    const hopAdmitted = makeRebacAdmittedRecords(hopMap);
    const p = createPermissions();
    const openShape: Record<string, ActionRule> = { read: { all: [] } };
    const ownerRows: Row[] = [
      {
        id: 'o1',
        primaryContactId: 'c1',
        primaryContact: { id: 'c1', ownerId: 'o1', name: 'A', permissionRules: openShape },
        contacts: [{ id: 'c1', ownerId: 'o1', name: 'A', permissionRules: openShape }],
      },
      {
        id: 'o2',
        primaryContactId: 'c2',
        primaryContact: { id: 'c2', ownerId: 'o2', name: 'B', permissionRules: null },
        contacts: [{ id: 'c2', ownerId: 'o2', name: 'B', permissionRules: null }],
      },
    ];
    for (const action of ['readViaPrimary', 'readViaList'] as const) {
      const cond = hopAdmitted(
        p,
        { resource: 'db:Owner', rowRuleShapes: { 'db:Contact': [openShape] } },
        action,
      );
      expect(toPrisma(cond, { map: hopMap.fieldMaps.db, model: 'Owner' })).toBeDefined();
      for (const row of ownerRows) {
        expect(checkRule(cond, row) === true).toBe(
          hopCheck(p, { resource: 'db:Owner', record: row }, action),
        );
      }
    }

    // additionalRules x rowRuleShapes cycle with grants === 'all' on target action:
    // throws by default (no fail-open), quarantines cleanly when onInvalidStoredRule is set.
    const withOperateAll = createPermissions();
    await withOperateAll.setup({ resource: 'db:Contact', actions: { operate: true } });
    const cyclicRowShape: Record<string, ActionRule> = { operate: 'read' };
    const cyclicAdditional: AdditionalRules = { 'db:Contact': { read: 'operate' } };
    expect(() =>
      hopAdmitted(
        withOperateAll,
        {
          resource: 'db:Contact',
          additionalRules: cyclicAdditional,
          rowRuleShapes: { 'db:Contact': [cyclicRowShape] },
        },
        'read',
      ),
    ).toThrow('stored outside the map');

    const quarantined: InvalidStoredRule[] = [];
    const forgivingHop = makeRebacAdmittedRecords(hopMap, {
      onInvalidStoredRule: (info) => quarantined.push(info),
    });
    expect(
      forgivingHop(
        withOperateAll,
        {
          resource: 'db:Contact',
          additionalRules: cyclicAdditional,
          rowRuleShapes: { 'db:Contact': [cyclicRowShape] },
        },
        'read',
      ),
    ).toBe(false);
    expect(quarantined).toHaveLength(1);
    expect(quarantined[0]?.source).toBe('additionalRule');

    // Dedupe onInvalidStoredRule when multiple delegating shapes reach the same bad additionalRule.
    const deduped: InvalidStoredRule[] = [];
    const deduping = makeRebacAdmittedRecords(hopMap, {
      onInvalidStoredRule: (info) => deduped.push(info),
    });
    deduping(
      p,
      {
        resource: 'db:Contact',
        additionalRules: {
          'db:Contact': {
            operate: { rule: { field: 'missingField', operator: Operator.equals, value: 'x' } },
          },
        },
        rowRuleShapes: {
          'db:Contact': [
            { read: 'operate' },
            { read: 'operate', extra: false },
            { read: { any: ['operate'] } },
          ],
        },
      },
      'read',
    );
    expect(deduped).toHaveLength(1);
  });

  test('onInvalidStoredRule quarantines poisoned rowRuleShapes and additionalRules without failing valid arms', () => {
    const p = createPermissions();
    const validShape: Record<string, ActionRule> = { read: { all: [] } };
    const poisonedNegated: Record<string, ActionRule> = {
      read: { rule: { field: 'name', operator: Operator.notEquals, value: 'x' } },
    };
    const poisonedDroppedColumn: Record<string, ActionRule> = {
      read: { rule: { field: 'deletedColumn', operator: Operator.equals, value: 'x' } },
    };
    const poisonedCycle: Record<string, ActionRule> = { read: 'operate', operate: 'read' };

    // Default (no onInvalidStoredRule) throws, matching makeRebacCheck.
    expect(() =>
      admitted(
        p,
        { resource: 'db:Contact', rowRuleShapes: { 'db:Contact': [validShape, poisonedNegated] } },
        'read',
      ),
    ).toThrow('stored outside the map');

    // With onInvalidStoredRule, poisoned shapes and additional rules are quarantined while valid ones stay active.
    const quarantined: InvalidStoredRule[] = [];
    const forgiving = makeRebacAdmittedRecords(schemaMap, {
      onInvalidStoredRule: (info) => quarantined.push(info),
    });
    const condition = forgiving(
      p,
      {
        resource: 'db:Contact',
        additionalRules: {
          'db:Contact': {
            read: { rule: { field: 'ghostField', operator: Operator.equals, value: 'y' } },
          },
        },
        rowRuleShapes: {
          'db:Contact': [validShape, poisonedNegated, poisonedDroppedColumn, poisonedCycle],
        },
      },
      'read',
    );
    expect(quarantined).toHaveLength(4);
    expect(quarantined.map((entry) => entry.source)).toEqual([
      'additionalRule',
      'rowRule',
      'rowRule',
      'rowRule',
    ]);
    expect(checkRule(condition, { id: 'c1', name: 'A', permissionRules: validShape })).toBe(true);
    expect(
      checkRule(condition, { id: 'c2', name: 'A', permissionRules: poisonedNegated }),
    ).not.toBe(true);
  });

  test('groups entitlements sharing (anchor.resource, anchor.path, owner, where) into one `in` leaf without colliding distinct RegExp wheres', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Space', actions: { own: true } });

    const holder = createPermissions();
    await holder.setup(
      [
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 'space-1', path: 'space' },
          actions: { read: true },
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 'space-2', path: 'space' },
          actions: { read: true },
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 'space-3', path: 'space' },
          actions: { read: true },
        },
      ],
      { owner },
    );

    const grouped = admitted(holder, { resource: 'db:Document' }, 'read');
    expect(JSON.stringify(grouped)).toContain(
      '"operator":"in","value":["space-1","space-2","space-3"]',
    );

    // Distinct RegExp wheres must NOT collide into one group.
    const regexHolder = createPermissions();
    await regexHolder.setup(
      [
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 'space-1', path: 'space' },
          where: { field: 'title', operator: Operator.matches, value: /^alpha/ },
          actions: { read: true },
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 'space-2', path: 'space' },
          where: { field: 'title', operator: Operator.matches, value: /^beta/ },
          actions: { read: true },
        },
      ],
      { owner },
    );
    const regexCondition = admitted(regexHolder, { resource: 'db:Document' }, 'read');
    const docSpace1Beta = {
      id: 'd1',
      title: 'beta-doc',
      ownerKind: 'SPACE',
      space: { id: 'space-1' },
    };
    const docSpace2Beta = {
      id: 'd2',
      title: 'beta-doc',
      ownerKind: 'SPACE',
      space: { id: 'space-2' },
    };
    expect(checkRule(regexCondition, docSpace1Beta)).not.toBe(true);
    expect(checkRule(regexCondition, docSpace2Beta)).toBe(true);
  });

  test('does not let poisoned entitlement wheres bypass assertPlainData via grouping', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Space', actions: { own: true } });

    const poisonedRegex = /^alpha/;
    Object.defineProperty(poisonedRegex, 'extra', { value: 1, enumerable: true });

    const getterWhere: Record<string, unknown> = { field: 'title', operator: Operator.equals };
    Object.defineProperty(getterWhere, 'value', {
      get: () => 'hello',
      enumerable: true,
    });

    const annotatedArray = ['a', 'b'];
    Object.defineProperty(annotatedArray, 'extra', { value: 1, enumerable: false });

    const poisonedCases: Condition[] = [
      { field: 'title', operator: Operator.matches, value: poisonedRegex },
      getterWhere as unknown as Condition,
      { field: 'title', operator: Operator.in, value: annotatedArray },
    ];
    const cleanCases: Condition[] = [
      { field: 'title', operator: Operator.matches, value: /^alpha/ },
      { field: 'title', operator: Operator.equals, value: 'hello' },
      { field: 'title', operator: Operator.in, value: ['a', 'b'] },
    ];

    for (let i = 0; i < poisonedCases.length; i++) {
      const holder = createPermissions();
      await holder.setup(
        [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Space', id: 'space-1', path: 'space' },
            where: cleanCases[i],
            actions: { read: true },
          },
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Space', id: 'space-2', path: 'space' },
            where: poisonedCases[i],
            actions: { read: true },
          },
        ],
        { owner },
      );

      let caught: unknown;
      try {
        admitted(holder, { resource: 'db:Document' }, 'read');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ReflectionRefusal);
      expect((caught as ReflectionRefusal).code).toBe('unsupported_condition');
    }
  });

  test('list-item lens depth truncation never caches away a cycle refusal in another branch', () => {
    const cyclicMap: SchemaMap<'db:Root' | 'db:Item'> = {
      fieldMaps: {
        db: {
          models: {
            Root: {
              fields: {
                id: strCol,
                items: relToMany('Item', ['parent.parent']),
              },
            },
            Item: {
              fields: {
                id: strCol,
                rootId: strCol,
                root: relToOne('Root', 'rootId'),
                parentId: optStr,
                parent: relToOne('Item', 'parentId'),
              },
            },
          },
        },
      },
      permissions: {
        'db:Root': {
          actions: {
            read: {
              rel: 'items',
              arrayOperator: 'any',
              condition: {
                any: [{ rel: 'parent', action: 'cycleB' }, 'cycleA'],
              },
            },
          },
        },
        'db:Item': {
          actions: {
            cycleA: false,
            cycleB: false,
          },
        },
      },
    };
    const cyclicAdmitted = makeRebacAdmittedRecords(cyclicMap);
    let caught: unknown;
    try {
      cyclicAdmitted(
        createPermissions(),
        {
          resource: 'db:Root',
          additionalRules: {
            'db:Item': {
              cycleA: { rel: 'parent', action: 'cycleB' },
              cycleB: { rel: 'parent', action: 'cycleA' },
            },
          },
        },
        'read',
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ReflectionRefusal);
    expect((caught as ReflectionRefusal).code).toBe('cycle');
  });

  test('simplifies reflected conditions via json-rules simplifyCondition (drops redundant exists, merges membership, collapses contradictions, tightens intervals)', () => {
    const permix = createPermissions();
    permix.setup([
      { resource: 'db:Space', id: 's1', actions: { own: true } },
      { resource: 'db:Space', id: 's2', actions: { own: true } },
    ]);

    // Redundant `space exists` drops when `space.id in ['s1', 's2']` already requires `space`.
    const hopped = admitted(permix, { resource: 'db:Document' }, { rel: 'space', action: 'own' });
    expect(hopped).toEqual({
      field: 'space.id',
      operator: Operator.in,
      value: ['s1', 's2'],
      caseInsensitive: false,
    });

    // Disjoint `any` equalities on one field merge into a single `in` condition.
    const merged = admitted(
      permix,
      { resource: 'db:Document' },
      {
        any: [
          { rule: { field: 'status', operator: Operator.equals, value: 'draft' } },
          { rule: { field: 'status', operator: Operator.equals, value: 'published' } },
        ],
      },
    );
    expect(merged).toEqual({
      field: 'status',
      operator: Operator.in,
      value: ['draft', 'published'],
      caseInsensitive: false,
    });

    // Contradictory `all` rules (typed membership and numeric interval) collapse to `false`,
    // including inside a `ListCheck` item condition.
    const impossible = admitted(
      permix,
      { resource: 'db:Document' },
      {
        all: [
          {
            rule: {
              field: 'status',
              operator: Operator.equals,
              value: 'draft',
              coerceType: 'String',
            },
          },
          {
            rule: {
              field: 'status',
              operator: Operator.equals,
              value: 'archived',
              coerceType: 'String',
            },
          },
        ],
      },
    );
    expect(impossible).toBe(false);

    const impossibleInterval = admitted(
      permix,
      { resource: 'db:Document' },
      {
        all: [
          { rule: { field: 'score', operator: Operator.greaterThan, value: 10 } },
          { rule: { field: 'score', operator: Operator.lessThan, value: 5 } },
        ],
      },
    );
    expect(impossibleInterval).toBe(false);

    const tightenedInterval = admitted(
      permix,
      { resource: 'db:Document' },
      {
        all: [
          { rule: { field: 'score', operator: Operator.greaterThanEquals, value: 10 } },
          { rule: { field: 'score', operator: Operator.lessThanEquals, value: 20 } },
        ],
      },
    );
    expect(tightenedInterval).toEqual({
      field: 'score',
      operator: Operator.between,
      value: [10, 20],
    });

    // Scalar equality keeps `caseInsensitive: false` so enum/Json comparisons stay exact under ambient globals.
    const exactNumeric = admitted(
      permix,
      { resource: 'db:Document' },
      { rule: { field: 'score', operator: Operator.equals, value: 10 } },
    );
    expect(exactNumeric).toEqual({
      field: 'score',
      operator: Operator.equals,
      value: 10,
      caseInsensitive: false,
    });

    const impossibleList = admitted(
      permix,
      { resource: 'db:Document' },
      {
        rel: 'collaborators',
        arrayOperator: ArrayOperator.any,
        condition: {
          all: [
            {
              rule: {
                field: 'role',
                operator: Operator.equals,
                value: 'editor',
                coerceType: 'String',
              },
            },
            {
              rule: {
                field: 'role',
                operator: Operator.equals,
                value: 'viewer',
                coerceType: 'String',
              },
            },
          ],
        },
      },
    );
    expect(impossibleList).toBe(false);
  });
});
