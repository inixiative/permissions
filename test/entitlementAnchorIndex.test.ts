import { describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import { Operator } from '@inixiative/json-rules';
import {
  createPermissions,
  type EntitlementEntry,
  makeRebacCheck,
  makeRebacPaths,
  PathLimitError,
  type PermixLike,
  type Row,
  type SchemaMap,
} from '../index';
import { mapOf, mapWith, type Rules } from './schemaMaps';

const baseMap = mapOf(
  {
    'db:Space': { organization: 'db:Organization' },
    'db:Document': { space: 'db:Space', organization: 'db:Organization' },
    'db:Placement': { document: 'db:Document', space: 'db:Space' },
  },
  { 'db:Document': ['ownerModel', 'kind'] },
  { 'db:Document': { placements: { item: 'db:Placement', down: ['space'] } } },
);

const rules: Rules = {
  permissions: {
    'db:Organization': { actions: { own: null, manage: 'own', read: 'manage' } },
    'db:Space': {
      actions: {
        own: { rel: 'organization', action: 'own' },
        manage: { any: ['own', { rel: 'organization', action: 'manage' }] },
        read: { any: ['manage', { rel: 'organization', action: 'read' }] },
      },
    },
    'db:Document': {
      actions: {
        manage: {
          any: [
            { rel: 'space', action: 'manage' },
            { rel: 'organization', action: 'manage' },
          ],
        },
        read: {
          any: [
            'manage',
            { rel: 'space', action: 'read' },
            { rel: 'organization', action: 'read' },
            { rel: 'placements', arrayOperator: 'any', condition: 'read' },
          ],
        },
      },
    },
    'db:Placement': { actions: { read: null } },
  },
};

const schemaMap: SchemaMap = {
  ...mapWith(baseMap, rules),
  polymorphismRegistries: {
    db: {
      Document: {
        axes: [
          {
            field: 'ownerModel',
            fkMap: {
              Space: ['spaceId'],
              Organization: ['organizationId'],
            },
          },
        ],
      },
    },
  },
};
const check = makeRebacCheck(schemaMap);
const paths = makeRebacPaths(schemaMap);

const documentEntry = (
  anchor: EntitlementEntry['anchor'],
  actions: EntitlementEntry['actions'] = { read: true },
  extra: Partial<EntitlementEntry> = {},
): EntitlementEntry => ({ resource: 'db:Document', anchor, actions, ...extra });

const asGenericPermix = (permix: PermixLike): PermixLike => ({
  check: (resource, action, id, data) => permix.check(resource, action, id, data),
  entitlements: (resource, action) => permix.entitlements?.(resource, action) ?? [],
  isSuperadmin: () => permix.isSuperadmin?.() ?? false,
});

const baseDocument: Row = {
  id: 'd1',
  ownerModel: 'Space',
  kind: 'spec',
  spaceId: 's1',
  organizationId: 'o1',
  organization: { id: 'o1' },
  space: { id: 's1', organizationId: 'o1', organization: { id: 'o1' } },
  placements: [],
};

describe('entitlement anchor index', () => {
  test('preserves setup order across multiple paths and delegation actions, matching generic PermixLike', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

    const holder = createPermissions();
    await holder.setup(
      [
        documentEntry(
          { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
          { read: true },
          { ref: 'ref-org-chain' },
        ),
        documentEntry({ resource: 'db:Document', id: 'd1' }, { read: true }, { ref: 'ref-self' }),
        documentEntry(
          { resource: 'db:Space', id: 's1', path: 'space' },
          { read: true },
          { ref: 'ref-space' },
        ),
        documentEntry(
          { resource: 'db:Document', id: 'd1' },
          { manage: true },
          { ref: 'ref-manage-self' },
        ),
      ],
      { owner },
    );

    const subject = { resource: 'db:Document', record: baseDocument };
    const indexedPaths = paths(holder, subject, 'read');
    const genericPaths = paths(asGenericPermix(holder), subject, 'read');
    expect(indexedPaths).toEqual(genericPaths);
    expect(indexedPaths).toEqual([
      [['ref-manage-self']],
      [['ref-org-chain']],
      [['ref-self']],
      [['ref-space']],
    ]);

    const limited = makeRebacPaths(schemaMap, { limit: 2 });
    expect(() => limited(holder, subject, 'read')).toThrow(PathLimitError);
    expect(() => limited(asGenericPermix(holder), subject, 'read')).toThrow(PathLimitError);
  });

  test('invalidates on incremental setup and replace: true', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

    const holder = createPermissions();
    await holder.setup(documentEntry({ resource: 'db:Document', id: 'd1' }), { owner });
    const d1 = { resource: 'db:Document', record: baseDocument };
    const d2 = { resource: 'db:Document', record: { ...baseDocument, id: 'd2' } };

    expect(check(holder, d1, 'read')).toBe(true);
    expect(check(holder, d2, 'read')).toBe(false);

    await holder.setup(documentEntry({ resource: 'db:Document', id: 'd2' }), { owner });
    expect(check(holder, d2, 'read')).toBe(true);

    await holder.setup(documentEntry({ resource: 'db:Document', id: 'd2' }), {
      owner,
      replace: true,
    });
    expect(check(holder, d1, 'read')).toBe(false);
    expect(check(holder, d2, 'read')).toBe(true);
  });

  test('enforces polymorphic relation kinds, list down lenses, and owner cycles', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

    const holder = createPermissions();
    await holder.setup(
      [
        documentEntry({ resource: 'db:Space', id: 's1', path: 'space' }),
        {
          resource: 'db:Placement',
          anchor: { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
          actions: { read: true },
        },
        {
          resource: 'db:Placement',
          anchor: { resource: 'db:Space', id: 's1', path: 'space' },
          actions: { read: true },
        },
      ],
      { owner },
    );

    // Wrong ownerModel fails relation.kinds on space
    expect(
      check(
        holder,
        { resource: 'db:Document', record: { ...baseDocument, ownerModel: 'User' } },
        'read',
      ),
    ).toBe(false);
    // Inside placements list (down: ['space']), `space.organization` is blocked by the list lens while `space` succeeds
    const blockedOnlyHolder = createPermissions();
    await blockedOnlyHolder.setup(
      {
        resource: 'db:Placement',
        anchor: { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
        actions: { read: true },
      },
      { owner },
    );
    const withPlacement: Row = {
      ...baseDocument,
      id: 'd-other',
      space: { id: 's-other', organizationId: 'o1', organization: { id: 'o1' } },
      placements: [{ id: 'p1', spaceId: 's1', space: baseDocument.space }],
    };
    expect(
      check(blockedOnlyHolder, { resource: 'db:Document', record: withPlacement }, 'read'),
    ).toBe(false);
    expect(check(holder, { resource: 'db:Document', record: withPlacement }, 'read')).toBe(
      check(asGenericPermix(holder), { resource: 'db:Document', record: withPlacement }, 'read'),
    );

    // Owner cycle terminates cleanly
    const a = createPermissions();
    const b = createPermissions();
    await a.setup(documentEntry({ resource: 'db:Document', id: 'd1' }), { owner: b });
    await b.setup(documentEntry({ resource: 'db:Document', id: 'd1' }), { owner: a });
    expect(check(a, { resource: 'db:Document', record: baseDocument }, 'read')).toBe(false);
  });

  test('evaluates multiple wheres sharing one anchor, custom idField, and multi-hop asOwner chains', async () => {
    const rootOwner = createPermissions();
    await rootOwner.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

    const middleOwner = createPermissions();
    await middleOwner.setup(
      [
        documentEntry(
          { resource: 'db:Space', id: 's1', path: 'space' },
          { read: true },
          { where: { field: 'kind', operator: Operator.equals, value: 'draft' } },
        ),
        documentEntry(
          { resource: 'db:Space', id: 's1', path: 'space' },
          { read: true },
          { where: { field: 'kind', operator: Operator.equals, value: 'spec' } },
        ),
      ],
      { owner: rootOwner },
    );
    const leaf = createPermissions();
    await leaf.setup(documentEntry({ resource: 'db:Document', id: 'd1' }), { owner: middleOwner });
    expect(check(leaf, { resource: 'db:Document', record: baseDocument }, 'read')).toBe(true);
    expect(
      check(leaf, { resource: 'db:Document', record: { ...baseDocument, kind: 'other' } }, 'read'),
    ).toBe(false);

    // Custom idField (`uid`)
    const itemSchema = mapWith(mapOf({}, { 'db:Item': ['uid'] }), {
      permissions: { 'db:Item': { actions: { read: null } } },
    });
    const checkItem = makeRebacCheck(itemSchema);
    const itemOwner = createPermissions();
    await itemOwner.setup({ resource: 'db:Item', actions: { read: true } });
    const itemHolder = createPermissions();
    await itemHolder.setup(
      { resource: 'db:Item', anchor: { resource: 'db:Item', id: 'u1' }, actions: { read: true } },
      { owner: itemOwner },
    );
    engineGlobals.with({ 'permissions.idField': 'uid' }, () => {
      expect(checkItem(itemHolder, { resource: 'db:Item', record: { uid: 'u1' } }, 'read')).toBe(
        true,
      );
      expect(checkItem(itemHolder, { resource: 'db:Item', record: { uid: 'u2' } }, 'read')).toBe(
        false,
      );
      expect(
        checkItem(
          asGenericPermix(itemHolder),
          { resource: 'db:Item', record: { uid: 'u1' } },
          'read',
        ),
      ).toBe(true);
    });
  });

  test('isolates anchor mutations after setup, prototype-inherited anchor fields, and entitlements() reads', async () => {
    const owner = createPermissions();
    await owner.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

    const holder = createPermissions();
    const mutableAnchor = { resource: 'db:Document', id: 'd1' };
    await holder.setup(documentEntry(mutableAnchor), { owner });
    mutableAnchor.id = 'd2';
    expect(check(holder, { resource: 'db:Document', record: baseDocument }, 'read')).toBe(true);
    expect(
      check(holder, { resource: 'db:Document', record: { ...baseDocument, id: 'd2' } }, 'read'),
    ).toBe(false);

    // Mutating returned entitlements()[0].anchor must not desync anchorIndex vs generic fallback
    const leaked = holder.entitlements('db:Document', 'read')[0];
    if (leaked) leaked.anchor.id = 'd2';
    expect(check(holder, { resource: 'db:Document', record: baseDocument }, 'read')).toBe(true);
    expect(
      check(asGenericPermix(holder), { resource: 'db:Document', record: baseDocument }, 'read'),
    ).toBe(true);

    // Prototype-inherited anchor and entry fields remain intact when snapshotted and deduplicate cleanly
    const prototypeHolder = createPermissions();
    const prototypeAnchor = Object.create({
      resource: 'db:Document',
      id: 'd1',
    }) as EntitlementEntry['anchor'];
    const prototypeEntry = Object.create(documentEntry(prototypeAnchor)) as EntitlementEntry;
    await prototypeHolder.setup(prototypeEntry, { owner });
    await prototypeHolder.setup(prototypeEntry, { owner });
    await prototypeHolder.setup(
      documentEntry({ resource: 'db:Document', id: 'd1', path: undefined }),
      { owner },
    );
    expect(prototypeHolder.entitlements('db:Document', 'read')).toHaveLength(1);
    expect(check(prototypeHolder, { resource: 'db:Document', record: baseDocument }, 'read')).toBe(
      true,
    );
  });
});
