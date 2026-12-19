import { describe, expect, test } from 'bun:test';
import {
  applyPermissions,
  type BuiltOwners,
  createPermissions,
  type Permissions,
  permixOf,
  type Row,
} from '../index';
import { checkWithRules, mapOf, type Rules } from './schemaMaps';

const schema: Rules = {
  permissions: {
    'db:organization': { actions: { own: null, manage: 'own', read: 'manage' } },
    'db:space': {
      actions: {
        own: { rel: 'organization', action: 'own' },
        manage: { any: ['own', { rel: 'organization', action: 'manage' }] },
        read: { any: ['manage', { rel: 'organization', action: 'read' }] },
      },
    },
  },
};
const check = checkWithRules(mapOf({ 'db:space': { organization: 'db:organization' } }));

const o1 = { id: 'o1' };
const s1 = { id: 's1', organizationId: 'o1', organization: o1 };
const s2 = { id: 's2', organizationId: 'o1', organization: o1 };
const can = async (table: Permissions, resource: string, record: Row, action: string) =>
  check(await permixOf(table), schema, { resource, record }, action);

const orgOwner: Permissions = [
  { entries: [{ resource: 'db:organization', id: 'o1', actions: { own: true } }] },
];

describe('permissions as data', () => {
  test('the empty permissions hold nothing', async () => {
    expect(await can([], 'db:organization', o1, 'read')).toBe(false);
  });

  test('a group without an owner is permissions grants', async () => {
    expect(await can(orgOwner, 'db:organization', o1, 'own')).toBe(true);
    expect(await can(orgOwner, 'db:space', s1, 'manage')).toBe(true);
  });

  test('a group with an owner applies its entries as entitlements backed by that permissions', async () => {
    const table: Permissions = [
      {
        entries: [
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's1' },
            actions: { manage: true },
          },
        ],
        owner: orgOwner,
      },
    ];
    expect(await can(table, 'db:space', s1, 'manage')).toBe(true);
    expect(await can(table, 'db:space', s2, 'manage')).toBe(false);
    expect(await can(table, 'db:organization', o1, 'read')).toBe(false);
  });

  test('nested owners: an entitlement backed by permissions whose own entitlement is backed by the org', async () => {
    const member: Permissions = [
      { entries: [{ resource: 'db:organization', id: 'o1', actions: { read: true } }] },
      {
        entries: [
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's1' },
            actions: { manage: true },
          },
        ],
        owner: orgOwner,
      },
    ];
    const holder: Permissions = [
      {
        entries: [
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's1' },
            actions: { manage: true },
          },
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's2' },
            actions: { manage: true },
          },
        ],
        owner: member,
      },
    ];
    expect(await can(holder, 'db:space', s1, 'manage')).toBe(true);
    expect(await can(holder, 'db:space', s2, 'manage')).toBe(false);
    expect(await can(holder, 'db:space', s2, 'read')).toBe(true);
  });

  test('applyPermissions adds to a permix the app already holds', async () => {
    const permix = createPermissions();
    await permix.setup({ resource: 'db:organization', id: 'o2', actions: { read: true } });
    await applyPermissions(permix, orgOwner);
    expect(permix.check('db:organization', 'read', 'o2')).toBe(true);
    expect(permix.check('db:organization', 'own', 'o1')).toBe(true);
  });

  test('applyPermissions and permixOf agree', async () => {
    const permix = createPermissions();
    await applyPermissions(permix, orgOwner);
    expect((await permixOf(orgOwner)).getJSON()).toEqual(permix.getJSON());
  });

  test('BuiltOwners rejects concurrent sharing and allows sequential reuse after rejection', async () => {
    const shared: BuiltOwners = new Map();
    const a: Permissions = [
      {
        entries: [
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's1' },
            actions: { manage: true },
          },
        ],
        owner: orgOwner,
      },
    ];
    const b: Permissions = [
      {
        entries: [
          {
            resource: 'db:space',
            anchor: { resource: 'db:space', id: 's2' },
            actions: { manage: true },
          },
        ],
        owner: orgOwner,
      },
    ];
    await expect(Promise.all([permixOf(a, shared), permixOf(b, shared)])).rejects.toThrow(
      /concurrent applyPermissions\/permixOf/i,
    );
    const pA = await permixOf(a, shared);
    const pB = await permixOf(b, shared);
    expect(check(pA, schema, { resource: 'db:space', record: s1 }, 'manage')).toBe(true);
    expect(check(pB, schema, { resource: 'db:space', record: s2 }, 'manage')).toBe(true);
    expect(shared.size).toBe(1);
  });

  test('BuiltOwners rolls back cyclic children on throw, matches fresh builds in both cycle orders, and caches acyclic diamonds above a cycle', async () => {
    const viaSpace = (owner: Permissions) => ({
      entries: [
        {
          resource: 'db:space',
          anchor: { resource: 'db:space', id: 's1' },
          actions: { manage: true },
        },
      ],
      owner,
    });

    const throwingShared: BuiltOwners = new Map();
    const throwingOwnerA: Permissions = [];
    const throwingOwnerB: Permissions = [viaSpace(throwingOwnerA)];
    throwingOwnerA.push(viaSpace(throwingOwnerB), {
      entries: [
        {
          resource: 'db:space',
          anchor: { resource: 'db:space', id: '' },
          actions: { manage: true },
        },
      ],
      owner: orgOwner,
    });
    await expect(
      permixOf([{ entries: [], owner: throwingOwnerA }], throwingShared),
    ).rejects.toThrow();
    expect(throwingShared.size).toBe(0);

    // Succeeding cycle: both [A, B] and [B, A] orders must match fresh builds without caching truncated stubs.
    const ownerA: Permissions = [
      { entries: [{ resource: 'db:space', id: 's1', actions: { manage: true } }] },
    ];
    const ownerB: Permissions = [viaSpace(ownerA)];
    ownerA.unshift(viaSpace(ownerB));

    for (const order of [
      [ownerA, ownerB],
      [ownerB, ownerA],
    ]) {
      const cycleShared: BuiltOwners = new Map();
      for (const owner of order) {
        const fresh = await permixOf<string>([viaSpace(owner)]);
        const shared = await permixOf<string>([viaSpace(owner)], cycleShared);
        expect(check(shared, schema, { resource: 'db:space', record: s1 }, 'manage')).toBe(
          check(fresh, schema, { resource: 'db:space', record: s1 }, 'manage'),
        );
        expect(check(shared, schema, { resource: 'db:space', record: s1 }, 'manage')).toBe(true);
      }
      expect(cycleShared.size).toBe(0);
    }

    // Acyclic 10-layer two-wide diamond above A <-> B caches the acyclic prefix instead of rebuilding O(2^d) times.
    let buildCount = 0;
    const countingMap = new Map() as BuiltOwners;
    const originalSet = countingMap.set.bind(countingMap);
    countingMap.set = (key, value) => {
      if (typeof value === 'symbol') buildCount++;
      return originalSet(key, value);
    };
    let layer: Permissions[] = [ownerA];
    for (let i = 0; i < 10; i++) layer = [layer.map(viaSpace), layer.map(viaSpace)];
    const topPermissions: Permissions = layer.map(viaSpace);
    const diamondShared = await permixOf<string>(topPermissions, countingMap);
    const diamondFresh = await permixOf<string>(topPermissions);
    expect(check(diamondShared, schema, { resource: 'db:space', record: s1 }, 'manage')).toBe(
      check(diamondFresh, schema, { resource: 'db:space', record: s1 }, 'manage'),
    );
    expect(check(diamondShared, schema, { resource: 'db:space', record: s1 }, 'manage')).toBe(true);
    // 20 acyclic diamond nodes cached once + 2 leaf calls into the 2-node cycle (A, B) = 24 builds (vs 4,094 uncached).
    expect(buildCount).toBe(24);
    expect(countingMap.size).toBe(20);
  });
});
