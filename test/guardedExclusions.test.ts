import { describe, expect, test } from 'bun:test';
import { type Condition, check as matches, Operator } from '@inixiative/json-rules';
import {
  type ActionRule,
  createPermissions,
  type EntitlementEntry,
  makeCanGrantEntitlement,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  pseudoRecordsOfEntitlement,
  type Row,
  validateActionRule,
  validateSchemaMap,
} from '../index';
import { mapOf, mapWith } from './schemaMaps';

const resource = 'db:Space';
const org = 'db:Organization';
const fields = mapOf({ [resource]: { organization: org } }, { [resource]: ['label'] });
const labelExists = { field: 'label', operator: Operator.exists };
const except = { field: 'label', operator: Operator.notEquals, value: 'payroll' };
const guarded: Condition = { all: [labelExists, except] };
const organizationReader = { rel: 'organization', action: 'read' };
const scoped = (condition: Condition): ActionRule => ({
  all: [
    { rule: { field: 'organization.id', operator: Operator.equals, value: 'A' } },
    organizationReader,
    { rule: condition },
  ],
});
const map = (read: ActionRule) =>
  mapWith(fields, {
    permissions: {
      [org]: { actions: { read: null } },
      [resource]: { actions: { read } },
    },
  });
const reader = async (...ids: string[]) => {
  const p = createPermissions();
  await p.setup(ids.map((id) => ({ resource: org, id, actions: { read: true } })));
  return p;
};
const space = (id: string, extra: Row) => ({
  id: 's',
  organizationId: id,
  organization: { id },
  ...extra,
});

describe('guarded exclusions', () => {
  for (const source of ['schema', 'tenant'] as const) {
    test(`${source} keeps the tenant and reader checks even for an actor who reads both organizations`, async () => {
      const condition =
        source === 'schema'
          ? guarded
          : {
              all: [
                labelExists,
                { field: 'label', operator: Operator.notIn, value: ['payroll', 'legal'] },
              ],
            };
      const rule = scoped(condition);
      const schema = map(source === 'schema' ? rule : null);
      const additionalRules = source === 'tenant' ? { [resource]: { read: rule } } : undefined;
      const check = makeRebacCheck(schema);
      const paths = makeRebacPaths(schema);
      const reflect = makeRebacAdmittedRecords(schema);
      const both = await reader('A', 'B');
      const other = await reader('B');
      for (const p of [both, other]) {
        const query = reflect(p, { resource, additionalRules }, 'read');
        for (const [record, allowed] of [
          [space('A', { label: 'open' }), p === both],
          [space('A', { label: 'payroll' }), false],
          [space('B', { label: 'open' }), false],
          [space('A', {}), false],
          [space('A', { label: undefined }), false],
          [space('A', { label: null }), false],
          [space('A', { label: 'open', organization: null }), false],
        ] as const) {
          const subject = { resource, record, additionalRules };
          expect(check(p, subject, 'read')).toBe(allowed);
          expect(paths(p, subject, 'read').length > 0).toBe(allowed);
          expect(matches(query, record) === true).toBe(allowed);
        }
      }
      await other.setup({ resource, id: 's', actions: { read: true } });
      expect(
        check(
          other,
          { resource, record: space('A', { label: 'payroll' }), additionalRules },
          'read',
        ),
      ).toBe(true);
    });

    test(`${source} needs real evidence on a grant stand-in`, async () => {
      const rule = scoped(guarded);
      const schema = map(source === 'schema' ? rule : null);
      const additional = source === 'tenant' ? { [resource]: { read: rule } } : undefined;
      const grant = makeCanGrantEntitlement(schema);
      const writer = await reader('A', 'B');
      const canGrant = (where?: Condition, id = 'A') => {
        const entry: EntitlementEntry = {
          resource,
          actions: { read: true },
          anchor: { resource: org, id, path: 'organization' },
          where,
        };
        const rows = pseudoRecordsOfEntitlement(schema, entry, { id });
        expect(rows).toHaveLength(1);
        return rows?.every((record) => grant(writer, entry, record, additional));
      };
      expect(canGrant()).toBe(false);
      expect(canGrant(guarded)).toBe(false);
      expect(canGrant({ field: 'label', operator: Operator.equals, value: 'payroll' })).toBe(false);
      const open = { field: 'label', operator: Operator.equals, value: 'open' };
      expect(canGrant(open)).toBe(true);
      expect(canGrant(open, 'B')).toBe(false);
    });
  }

  test('the evidence must be in the same condition and the field must be a local column', () => {
    const schemaMap = map(null);
    const context = { schemaMap, resource };
    const stamp = { coerceType: 'String' as const };
    const saved = {
      all: [
        { ...labelExists, ...stamp },
        { ...except, ...stamp },
      ],
    };
    expect(validateActionRule(scoped(guarded), context).ok).toBe(true);
    expect(validateActionRule(scoped(saved), context).ok).toBe(true);
    for (const rule of [
      { all: [{ rule: labelExists }, { rule: except }] },
      { rule: { any: [labelExists, except] } },
      { rule: { all: [labelExists, { any: [except, true] }] } },
      { rule: { all: [labelExists, { ...except, value: 1 }] } },
      { rule: { all: [labelExists, { ...except, value: 1, ...stamp }] } },
      ...['actor:User.id', 'organization.id', 'organization', 'missing'].map((field) => ({
        rule: {
          all: [
            { ...labelExists, field },
            { ...except, field },
          ],
        },
      })),
    ]) {
      expect(validateActionRule(rule, context).ok).toBe(false);
      expect(validateSchemaMap(map(rule)).ok).toBe(false);
      expect(() =>
        makeRebacCheck(map(rule))(
          createPermissions(),
          {
            resource,
            record: space('A', { label: 'open' }),
          },
          'read',
        ),
      ).toThrow();
    }
  });
});
