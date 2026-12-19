import { describe, expect, test } from 'bun:test';
import { engineGlobals, Operator } from '@inixiative/json-rules';
import {
  type BuiltOwners,
  createPermissions,
  installPermissions,
  makeRebacCheck,
  makeRebacPaths,
  type Permissions,
  type PermixLike,
  permixOf,
  type SchemaMap,
  withoutRedundantEntitlements,
} from '../index';

const strCol = {
  kind: 'scalar' as const,
  type: 'String' as const,
  isList: false,
  isRequired: true,
};
const optStr = {
  kind: 'scalar' as const,
  type: 'String' as const,
  isList: false,
  isRequired: false,
};
const relToOne = (model: string, fromField: string) => ({
  kind: 'object' as const,
  type: model,
  isList: false,
  isRequired: false,
  fromFields: [fromField],
  toFields: ['id'],
});

const schemaMap: SchemaMap = {
  fieldMaps: {
    db: {
      models: {
        Organization: { fields: { id: strCol } },
        Space: {
          fields: {
            id: strCol,
            organizationId: optStr,
            organization: relToOne('Organization', 'organizationId'),
          },
        },
        Document: {
          fields: {
            id: strCol,
            status: strCol,
            ownerKind: strCol,
            spaceId: optStr,
            organizationId: optStr,
            folderId: optStr,
            space: relToOne('Space', 'spaceId'),
            organization: relToOne('Organization', 'organizationId'),
            folder: relToOne('Folder', 'folderId'),
          },
        },
        Folder: {
          fields: {
            id: strCol,
            documents: {
              kind: 'object' as const,
              type: 'Document',
              isList: true,
              isRequired: false,
              annotations: { permissions: { down: ['space'] } },
            },
          },
        },
      },
      enums: {},
    },
  },
  polymorphismRegistries: {
    db: {
      Document: {
        axes: [
          {
            field: 'ownerKind',
            fkMap: {
              SPACE: ['spaceId'],
              ORG: ['organizationId'],
            },
          },
        ],
      },
    },
  },
  permissions: {
    'db:Organization': { actions: { own: null, read: 'own' } },
    'db:Space': {
      actions: {
        own: null,
        read: { any: ['own', { rel: 'organization', action: 'read' }] },
      },
    },
    'db:Document': {
      actions: {
        manage: null,
        read: { any: ['manage', { rel: 'space', action: 'read' }] },
      },
    },
    'db:Folder': {
      actions: {
        readViaDocs: {
          rel: 'documents',
          arrayOperator: 'any',
          condition: 'manage',
        },
      },
    },
  },
};

const check = makeRebacCheck(schemaMap);
const paths = makeRebacPaths(schemaMap);

/** Wraps a `Permix` as an opaque generic `PermixLike` so `entitled` takes the non-indexed fallback. */
const asGenericPermix = (permix: PermixLike): PermixLike => ({
  check: (resource, action, id, data) => permix.check(resource, action, id, data),
  isSuperadmin: () => permix.isSuperadmin?.() ?? false,
  entitlements: (resource, action) => permix.entitlements?.(resource, action) ?? [],
});

describe('entitlement anchor index', () => {
  test('preserves exact setup order and all refs across mixed self + pathed anchors and delegation actions', async () => {
    const ownerA = createPermissions();
    const ownerB = createPermissions();
    await ownerA.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });
    await ownerB.setup({ resource: 'db:Space', id: 's1', actions: { own: true } });

    const holder = createPermissions();
    await holder.setup(
      [
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
          actions: { read: true },
          ref: 'e1-org-path',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Document', id: 'd1' },
          actions: { read: true },
          ref: 'e2-self',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 's1', path: 'space' },
          actions: { manage: true },
          ref: 'e3-space-manage',
        },
      ],
      { owner: ownerA },
    );
    await holder.setup(
      [
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Document', id: 'd1' },
          actions: { read: true },
          ref: 'e4-self-ownerB',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 's1', path: 'space' },
          actions: { read: true },
          ref: 'e5-space-read',
        },
      ],
      { owner: ownerB },
    );

    const doc = {
      id: 'd1',
      status: 'open',
      ownerKind: 'SPACE',
      spaceId: 's1',
      space: { id: 's1', organizationId: 'o1', organization: { id: 'o1' } },
    };

    const indexedPaths = paths(holder, { resource: 'db:Document', record: doc }, 'read');
    const genericPaths = paths(
      asGenericPermix(holder),
      { resource: 'db:Document', record: doc },
      'read',
    );
    expect(indexedPaths).toEqual(genericPaths);
    expect(indexedPaths).toEqual([
      [['e1-org-path']],
      [['e2-self']],
      [['e4-self-ownerB']],
      [['e5-space-read']],
      [['e3-space-manage']],
    ]);

    // `limit` must observe the exact same limit behavior as the generic fallback.
    const limitedPaths = makeRebacPaths(schemaMap, { limit: 2 });
    expect(() => limitedPaths(holder, { resource: 'db:Document', record: doc }, 'read')).toThrow();
    expect(() =>
      limitedPaths(asGenericPermix(holder), { resource: 'db:Document', record: doc }, 'read'),
    ).toThrow();
    const limit5 = makeRebacPaths(schemaMap, { limit: 5 });
    expect(limit5(holder, { resource: 'db:Document', record: doc }, 'read')).toEqual(
      limit5(asGenericPermix(holder), { resource: 'db:Document', record: doc }, 'read'),
    );
  });

  test('invalidates on incremental setup and clears on setup({ replace: true })', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Document', actions: { read: true } });

    const holder = createPermissions();
    await holder.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true },
      },
      { owner },
    );

    const d1 = { id: 'd1', status: 'open', ownerKind: 'SPACE' };
    const d2 = { id: 'd2', status: 'open', ownerKind: 'SPACE' };

    // First check builds the anchor index for (db:Document, read).
    expect(check(holder, { resource: 'db:Document', record: d1 }, 'read')).toBe(true);
    expect(check(holder, { resource: 'db:Document', record: d2 }, 'read')).toBe(false);

    // Incremental setup must invalidate the anchor index so d2 becomes visible.
    await holder.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd2' },
        actions: { read: true },
      },
      { owner },
    );
    expect(check(holder, { resource: 'db:Document', record: d1 }, 'read')).toBe(true);
    expect(check(holder, { resource: 'db:Document', record: d2 }, 'read')).toBe(true);

    // Replace must clear previous buckets and anchor indexes completely.
    await holder.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd2' },
        actions: { read: true },
      },
      { owner, replace: true },
    );
    expect(check(holder, { resource: 'db:Document', record: d1 }, 'read')).toBe(false);
    expect(check(holder, { resource: 'db:Document', record: d2 }, 'read')).toBe(true);
  });

  test('enforces polymorphic kinds, declared list down lenses, shared anchors with wheres, and owner cycles', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Document', actions: { read: true, manage: true } });

    const holder = createPermissions();
    await holder.setup(
      [
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 's1', path: 'space' },
          where: { field: 'status', operator: Operator.equals, value: 'published' },
          actions: { read: true, manage: true },
          ref: 'space-pub',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Space', id: 's1', path: 'space' },
          where: { field: 'status', operator: Operator.equals, value: 'archived' },
          actions: { read: true },
          ref: 'space-arch',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
          actions: { read: true, manage: true },
          ref: 'org-deep',
        },
      ],
      { owner },
    );

    const spaceDocPub = {
      id: 'd1',
      status: 'published',
      ownerKind: 'SPACE',
      spaceId: 's1',
      space: { id: 's1', organizationId: 'o1', organization: { id: 'o1' } },
    };
    const spaceDocArch = { ...spaceDocPub, id: 'd2', status: 'archived' };
    const wrongKindDoc = { ...spaceDocPub, id: 'd3', ownerKind: 'ORG', status: 'published' };

    for (const record of [spaceDocPub, spaceDocArch, wrongKindDoc]) {
      expect(check(holder, { resource: 'db:Document', record }, 'read')).toBe(
        check(asGenericPermix(holder), { resource: 'db:Document', record }, 'read'),
      );
    }
    expect(check(holder, { resource: 'db:Document', record: spaceDocPub }, 'read')).toBe(true);
    expect(check(holder, { resource: 'db:Document', record: spaceDocArch }, 'read')).toBe(true);
    expect(check(holder, { resource: 'db:Document', record: wrongKindDoc }, 'read')).toBe(false);

    // Under Folder.documents (down: ['space']), 'space.organization' is outside the lens while 'space' is inside.
    const folderDraft = {
      id: 'f1',
      documents: [{ ...spaceDocPub, status: 'draft' }],
    };
    const folderPub = {
      id: 'f2',
      documents: [spaceDocPub],
    };
    expect(check(holder, { resource: 'db:Folder', record: folderDraft }, 'readViaDocs')).toBe(
      false,
    );
    expect(check(holder, { resource: 'db:Folder', record: folderPub }, 'readViaDocs')).toBe(true);
    expect(check(holder, { resource: 'db:Folder', record: folderDraft }, 'readViaDocs')).toBe(
      check(asGenericPermix(holder), { resource: 'db:Folder', record: folderDraft }, 'readViaDocs'),
    );

    // Owner cycle denies cleanly through the anchor index (no infinite recursion).
    const loopA = createPermissions();
    const loopB = createPermissions();
    await loopA.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true },
      },
      { owner: loopB },
    );
    await loopB.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true },
      },
      { owner: loopA },
    );
    expect(check(loopA, { resource: 'db:Document', record: spaceDocPub }, 'read')).toBe(false);
  });

  test('BuiltOwners refuses concurrent reuse, allows sequential reuse, and cleans up on error', async () => {
    const sharedOwner: Permissions = [
      { entries: [{ resource: 'db:Document', actions: { read: true } }] },
    ];
    const holderA: Permissions = [
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: 'd1' },
            actions: { read: true },
          },
        ],
        owner: sharedOwner,
      },
    ];
    const holderB: Permissions = [
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: 'd2' },
            actions: { read: true },
          },
        ],
        owner: sharedOwner,
      },
    ];

    // Sequential reuse builds sharedOwner once and admits both holders.
    const sequentialBuilt: BuiltOwners = new Map();
    const permixA = await permixOf(holderA, sequentialBuilt);
    const permixB = await permixOf(holderB, sequentialBuilt);
    expect(sequentialBuilt.size).toBe(1);
    expect(
      check(
        permixA,
        { resource: 'db:Document', record: { id: 'd1', status: 'o', ownerKind: 'SPACE' } },
        'read',
      ),
    ).toBe(true);
    expect(
      check(
        permixB,
        { resource: 'db:Document', record: { id: 'd2', status: 'o', ownerKind: 'SPACE' } },
        'read',
      ),
    ).toBe(true);

    // Concurrent sharing of one BuiltOwners map fails loudly instead of silently returning an empty owner.
    const concurrentBuilt: BuiltOwners = new Map();
    await expect(
      Promise.all([permixOf(holderA, concurrentBuilt), permixOf(holderB, concurrentBuilt)]),
    ).rejects.toThrow(/BuiltOwners map cannot be shared across concurrent/);

    // A failed install does not poison BuiltOwners with an in-progress marker.
    const badOwner: Permissions = [
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: '' },
            actions: { read: true },
          },
        ],
      },
    ];
    const recoveringBuilt: BuiltOwners = new Map();
    await expect(
      installPermissions(createPermissions(), [{ entries: [], owner: badOwner }], recoveringBuilt),
    ).rejects.toThrow();
    expect(recoveringBuilt.has(badOwner)).toBe(false);
    // Subsequent sequential call on the same map succeeds.
    const recovered = await permixOf(holderA, recoveringBuilt);
    expect(
      check(
        recovered,
        { resource: 'db:Document', record: { id: 'd1', status: 'o', ownerKind: 'SPACE' } },
        'read',
      ),
    ).toBe(true);
  });

  test('respects custom permissions.idField on anchor index and generic fallback', async () => {
    const customSchema: SchemaMap = {
      fieldMaps: {
        db: {
          models: {
            Item: { fields: { uid: strCol } },
          },
          enums: {},
        },
      },
      permissions: { 'db:Item': { actions: { read: null } } },
    };
    const checkCustom = makeRebacCheck(customSchema);
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Item', actions: { read: true } });
    const holder = createPermissions();
    await holder.setup(
      { resource: 'db:Item', anchor: { resource: 'db:Item', id: 'u1' }, actions: { read: true } },
      { owner },
    );

    engineGlobals.with({ 'permissions.idField': 'uid' }, () => {
      expect(checkCustom(holder, { resource: 'db:Item', record: { uid: 'u1' } }, 'read')).toBe(
        true,
      );
      expect(checkCustom(holder, { resource: 'db:Item', record: { uid: 'u2' } }, 'read')).toBe(
        false,
      );
      expect(
        checkCustom(
          asGenericPermix(holder),
          { resource: 'db:Item', record: { uid: 'u1' } },
          'read',
        ),
      ).toBe(true);
    });
  });

  test('rolls back cyclic child entries in BuiltOwners when an ancestor install throws', async () => {
    const ownerA: Permissions = [];
    const ownerB: Permissions = [
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: 'd1' },
            actions: { read: true },
          },
        ],
        owner: ownerA,
      },
    ];
    ownerA.push(
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: 'd1' },
            actions: { read: true },
          },
        ],
        owner: ownerB,
      },
      {
        entries: [
          {
            resource: 'db:Document',
            anchor: { resource: 'db:Document', id: '' },
            actions: { read: true },
          },
        ],
        owner: ownerB,
      },
    );

    const sharedBuilt: BuiltOwners = new Map();
    await expect(permixOf([{ entries: [], owner: ownerA }], sharedBuilt)).rejects.toThrow();
    expect(sharedBuilt.size).toBe(0);
    await expect(
      permixOf(
        [
          {
            entries: [
              {
                resource: 'db:Document',
                anchor: { resource: 'db:Document', id: 'd1' },
                actions: { read: true },
              },
            ],
            owner: ownerB,
          },
        ],
        sharedBuilt,
      ),
    ).rejects.toThrow();
  });

  test('snapshots anchor on setup, keeps multi-hop owner chains indexed, and separates distinct paths sharing an id', async () => {
    const rootOwner = createPermissions();
    await rootOwner.setup({ resource: 'db:Document', actions: { read: true } });
    const midOwner = createPermissions();
    await midOwner.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'same-id' },
        actions: { read: true },
        ref: 'mid-self',
      },
      { owner: rootOwner },
    );
    const holder = createPermissions();
    const mutableAnchor = { resource: 'db:Space', id: 'same-id', path: 'space' };
    await holder.setup(
      [
        {
          resource: 'db:Document',
          anchor: mutableAnchor,
          actions: { read: true },
          ref: 'leaf-space',
        },
        {
          resource: 'db:Document',
          anchor: { resource: 'db:Document', id: 'same-id' },
          actions: { read: true },
          ref: 'leaf-self',
        },
      ],
      { owner: midOwner },
    );

    const doc = {
      id: 'same-id',
      status: 'open',
      ownerKind: 'SPACE',
      spaceId: 'same-id',
      space: { id: 'same-id' },
    };
    expect(check(holder, { resource: 'db:Document', record: doc }, 'read')).toBe(true);
    // Mutating the caller's anchor object after setup does not desync the anchor index, stored entries, or setup dedupe.
    mutableAnchor.id = 'mutated-id';
    await holder.setup(
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Space', id: 'same-id', path: 'space' },
        actions: { read: true },
        ref: 'leaf-space',
      },
      { owner: midOwner },
    );
    expect(holder.entitlements('db:Document', 'read')).toHaveLength(2);
    expect(paths(holder, { resource: 'db:Document', record: doc }, 'read')).toEqual(
      paths(asGenericPermix(holder), { resource: 'db:Document', record: doc }, 'read'),
    );
    expect(paths(holder, { resource: 'db:Document', record: doc }, 'read')).toEqual([
      [['leaf-space', 'mid-self']],
      [['leaf-self', 'mid-self']],
    ]);
  });

  test('withoutRedundantEntitlements preserves order and deduplicates bucketed entries', () => {
    const entries = [
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true },
        ref: 'first-narrow',
      },
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd2' },
        actions: { read: true },
        ref: 'unique-d2',
      },
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true, manage: true },
        ref: 'wider-d1',
      },
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Document', id: 'd1' },
        actions: { read: true, manage: true },
        ref: 'duplicate-wider-d1',
      },
      {
        resource: 'db:Document',
        anchor: { resource: 'db:Space', id: 'd1', path: 'space' },
        actions: { read: true },
        ref: 'pathed-same-id',
      },
    ];
    expect(withoutRedundantEntitlements(entries).map((entry) => entry.ref)).toEqual([
      'unique-d2',
      'wider-d1',
      'pathed-same-id',
    ]);
  });
});
