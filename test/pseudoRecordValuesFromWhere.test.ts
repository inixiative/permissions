import { describe, expect, test } from 'bun:test';
import { Operator } from '@inixiative/json-rules';
import {
  createPermissions,
  type EntitlementEntry,
  type PermissionEntry,
  pseudoRecordsOfEntitlement,
} from '../index';
import { canGrantWithRules, checkWithRules, mapOf, type Rules } from './schemaMaps';

const relations = {
  'db:space': { organization: 'db:organization' },
  'db:integration': { space: 'db:space' },
};
const flat = mapOf(relations, {
  'db:space': ['name', 'label'],
  'db:integration': ['label', 'priority'],
});
const schema: Rules = {
  permissions: {
    'db:organization': { actions: { own: null, manage: 'own' } },
    'db:space': {
      actions: {
        own: { rel: 'organization', action: 'own' },
        manage: { any: ['own', { rel: 'organization', action: 'manage' }] },
        read: 'manage',
      },
    },
    'db:integration': {
      actions: {
        manage: {
          any: [
            { rel: 'space', action: 'manage' },
            {
              all: [
                { rule: { field: 'priority', operator: Operator.equals, value: 5 } },
                { rel: 'space', action: 'read' },
              ],
            },
          ],
        },
        label: {
          all: [
            { rule: { field: 'label', operator: Operator.equals, value: 'Ops' } },
            { rel: 'space', action: 'read' },
          ],
        },
      },
    },
  },
};
const o1 = { id: 'o1' };
const o2 = { id: 'o2' };
const s1 = { id: 's1', organizationId: 'o1', organization: o1 };

describe('the values of the where a grant copies onto its pseudo records', () => {
  test('an exclusion cannot establish the writer’s authority or pin a value', async () => {
    const entry: EntitlementEntry = {
      resource: 'db:integration',
      anchor: { resource: 'db:space', id: 's1', path: 'space' },
      where: {
        all: [
          { field: 'label', operator: Operator.exists },
          { field: 'label', operator: Operator.notEquals, value: 'Secret' },
        ],
      },
      actions: { label: true },
    };
    const records = pseudoRecordsOfEntitlement(flat, entry, s1);
    expect(records).toHaveLength(1);
    const writer = createPermissions();
    await writer.setup({ resource: 'db:space', id: 's1', actions: { read: true } });
    const canGrant = canGrantWithRules(flat);
    for (const record of records ?? []) {
      expect(record).not.toHaveProperty('label');
      expect(canGrant(writer, schema, entry, record)).toBe(false);
      await writer.setup({ resource: 'db:integration', actions: { label: true } });
      expect(canGrant(writer, schema, entry, record)).toBe(true);
    }
  });

  test('a grant above a space cannot establish the unknown spaceId by exclusion', () => {
    const rules: Rules = {
      permissions: {
        'db:integration': {
          actions: {
            read: {
              rule: {
                all: [
                  { field: 'spaceId', operator: Operator.exists },
                  { field: 'spaceId', operator: Operator.notEquals, value: 'private' },
                ],
              },
            },
          },
        },
      },
    };
    const writer = createPermissions();
    const canGrant = canGrantWithRules(flat);
    for (const [anchor, row, expected] of [
      [{ resource: 'db:organization', path: 'space.organization', id: 'o1' }, o1, false],
      [{ resource: 'db:space', path: 'space', id: 's1' }, s1, true],
    ] as const) {
      const entry = { resource: 'db:integration', actions: { read: true }, anchor };
      const records = pseudoRecordsOfEntitlement(flat, entry, row);
      expect(records).toHaveLength(1);
      for (const record of records ?? []) {
        expect(record.spaceId).toBe(expected ? 's1' : undefined);
        expect(canGrant(writer, rules, entry, record)).toBe(expected);
      }
    }
  });

  test('pseudoRecordsOfEntitlement is null for an anchor row that is not the entry’s', () => {
    const e: EntitlementEntry = {
      resource: 'db:space',
      anchor: { resource: 'db:organization', id: 'o1', path: 'organization' },
      actions: { manage: true },
    };
    expect(pseudoRecordsOfEntitlement(flat, e, o2)).toBeNull();
  });
  test('a non-equals leaf pins nothing: the writer must cover every value it admits', () => {
    const e = {
      resource: 'db:integration',
      anchor: { resource: 'db:space', id: 's1', path: 'space' },
      where: { field: 'priority', operator: 'greaterThan', value: 5 },
      actions: { manage: true },
    } as EntitlementEntry;
    const pseudoRecord = pseudoRecordsOfEntitlement(flat, e, s1) ?? [];
    expect(pseudoRecord.every((r) => !('priority' in r))).toBe(true);
    const reader = createPermissions();
    return reader
      .setup({ resource: 'db:space', id: 's1', actions: { read: true } } as PermissionEntry)
      .then(() => {
        expect(pseudoRecord.every((r) => canGrantWithRules(flat)(reader, schema, e, r))).toBe(
          false,
        );
      });
  });
  test('an equals with options (caseInsensitive) pins nothing', async () => {
    const e = {
      resource: 'db:integration',
      anchor: { resource: 'db:space', id: 's1', path: 'space' },
      where: { field: 'label', operator: 'equals', value: 'Ops', caseInsensitive: true },
      actions: { label: true },
    } as EntitlementEntry;
    const pseudoRecord = pseudoRecordsOfEntitlement(flat, e, s1) ?? [];
    const reader = createPermissions();
    await reader.setup({
      resource: 'db:space',
      id: 's1',
      actions: { read: true },
    } as PermissionEntry);
    expect(pseudoRecord.every((r) => canGrantWithRules(flat)(reader, schema, e, r))).toBe(false);
  });
  test('a dotted equals leaf is not pinned as a literal key', () => {
    const e = {
      resource: 'db:integration',
      anchor: { resource: 'db:space', id: 's1', path: 'space' },
      where: { field: 'space.name', operator: 'equals', value: 'x' },
      actions: { manage: true },
    } as EntitlementEntry;
    expect(pseudoRecordsOfEntitlement(flat, e, s1)?.every((r) => !('space.name' in r))).toBe(true);
  });
});

describe("the app's json-rules string settings never reach permissions (R99)", () => {
  test('with case-insensitive strings on globally, a where and a kind leaf still match exactly', async () => {
    const { engineGlobals } = await import('@inixiative/globals');
    engineGlobals.set('jsonRules.string.caseInsensitive', true);
    try {
      const reader = createPermissions();
      await reader.setup({
        resource: 'db:space',
        id: 's1',
        actions: { read: true },
      } as PermissionEntry);
      const ops = {
        resource: 'db:integration',
        anchor: { resource: 'db:space', id: 's1', path: 'space' },
        where: { field: 'label', operator: 'equals', value: 'Ops' },
        actions: { label: true },
      } as EntitlementEntry;
      const pseudoRecord = pseudoRecordsOfEntitlement(flat, ops, s1) ?? [];
      expect(pseudoRecord.map((record) => record.label)).toEqual(['Ops']);
      const check = checkWithRules(flat);
      expect(
        check(
          reader,
          schema,
          { resource: 'db:integration', record: { label: 'ops', spaceId: 's1', space: s1 } },
          'label',
        ),
      ).toBe(false);
      expect(
        check(
          reader,
          schema,
          { resource: 'db:integration', record: { label: 'Ops', spaceId: 's1', space: s1 } },
          'label',
        ),
      ).toBe(true);
    } finally {
      engineGlobals.reset();
    }
  });
});
