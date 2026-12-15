import { describe, expect, test } from 'bun:test';
import { check as checkRule, Operator, toPrisma } from '@inixiative/json-rules';
import {
  type ActionRule,
  type AdditionalRules,
  createPermissions,
  makeCanGrantEntitlement,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  type PermixLike,
  type Row,
} from '../index';
import {
  actorData,
  checkWithRules,
  mapOf,
  mapWith,
  pathsWithRules,
  type Rules,
} from './schemaMaps';

const permix: PermixLike = {
  check: () => false,
  isSuperadmin: () => false,
};
const stranger = actorData('User', { id: 'stranger' });

const schema: Rules = {
  permissions: {
    'db:organization': {
      actions: {
        own: {
          rule: {
            all: [
              { field: 'ownerId', operator: Operator.exists },
              { field: 'actor:User.id', operator: Operator.exists },
              { field: 'ownerId', operator: Operator.equals, path: 'actor:User.id' },
            ],
          },
        },
        read: 'own',
      },
    },
    'db:contact': {
      actions: { own: { rel: 'organization', action: 'own' }, manage: 'own', read: 'manage' },
    },
  },
};

const text = { kind: 'scalar', type: 'String', isList: false, isRequired: true } as const;
const baseMap = mapOf(
  { 'db:contact': { organization: 'db:organization' } },
  { 'db:organization': ['ownerId'], 'db:contact': ['label'] },
);
const schemaMap = {
  ...baseMap,
  fieldMaps: {
    ...baseMap.fieldMaps,
    db: {
      models: {
        organization: {
          fields: {
            id: text,
            ownerId: text,
          },
        },
        contact: {
          fields: {
            id: text,
            organizationId: text,
            organization: {
              kind: 'object' as const,
              type: 'organization',
              isList: false,
              isRequired: false,
              fromFields: ['organizationId'],
              toFields: ['id'],
            },
            label: { ...text, isRequired: false },
          },
        },
      },
    },
  },
};

const scopedToOrg = (orgId: string, rule: ActionRule): ActionRule => ({
  all: [{ rule: { field: 'organization.id', operator: Operator.equals, value: orgId } }, rule],
});

const organization = (id: string): Row => ({ id, ownerId: `owner-${id}` });
const contactOf = (owner: Row, fields: Row = {}): Row => ({
  id: 'contact-1',
  organizationId: owner.id,
  organization: owner,
  ...fields,
});

const check = checkWithRules(schemaMap);
const can = (
  record: Row,
  action: string,
  additionalRules?: AdditionalRules,
  resource = 'db:contact',
) => check(permix, schema, { resource, record, bridgeData: stranger, additionalRules }, action);

describe('declarative additional rules', () => {
  test('widen only the scoped resource, tenant, and action they name — and reflect identically', async () => {
    const additionalRules: AdditionalRules = {
      'db:contact': { read: scopedToOrg('org-1', true) },
    };
    const org1 = organization('org-1');
    const org2 = organization('org-2');
    expect(can(contactOf(org1), 'read')).toBe(false);
    expect(can(contactOf(org1), 'read', additionalRules)).toBe(true);
    expect(can(contactOf(org1), 'manage', additionalRules)).toBe(false);
    expect(can(contactOf(org2), 'read', additionalRules)).toBe(false);
    expect(can(org1, 'read', additionalRules, 'db:organization')).toBe(false);

    // Exact parity between check() and admittedRecords() — per-call tenancy scoping on one instance
    const fullMap = mapWith(schemaMap, schema);
    const checkOne = makeRebacCheck(fullMap);
    const admitted = makeRebacAdmittedRecords(fullMap);
    const actor = createPermissions();
    const rows = [
      { ...contactOf(org1), id: 'c1' },
      { ...contactOf(org2), id: 'c2' },
    ];
    const condition = admitted(
      actor,
      { resource: 'db:contact', bridgeData: stranger, additionalRules },
      'read',
    );
    for (const record of rows) {
      expect(checkRule(condition, record) === true).toBe(
        checkOne(
          actor,
          { resource: 'db:contact', record, bridgeData: stranger, additionalRules },
          'read',
        ),
      );
    }
    expect(rows.filter((r) => checkRule(condition, r) === true).map((r) => r.id)).toEqual(['c1']);
    expect(
      toPrisma(condition, { map: fullMap.fieldMaps.db, model: 'contact' }).steps[0]?.operation,
    ).toBe('where');
  });

  test('apply at every resource a { rel } walk reaches, in both check() and admittedRecords()', () => {
    const viaOrganization: Rules = {
      permissions: {
        ...schema.permissions,
        'db:contact': { actions: { read: { rel: 'organization', action: 'read' } } },
      },
    };
    const additionalRules: AdditionalRules = {
      'db:organization': {
        read: { rule: { field: 'id', operator: Operator.equals, value: 'org-1' } },
      },
    };
    const fullMap = mapWith(schemaMap, viaOrganization);
    const checkOne = makeRebacCheck(fullMap);
    const admitted = makeRebacAdmittedRecords(fullMap);
    const actor = createPermissions();
    const rows = [
      { ...contactOf(organization('org-1')), id: 'c1' },
      { ...contactOf(organization('org-2')), id: 'c2' },
    ];
    const condition = admitted(
      actor,
      { resource: 'db:contact', bridgeData: stranger, additionalRules },
      'read',
    );
    for (const record of rows) {
      expect(checkRule(condition, record) === true).toBe(
        checkOne(
          actor,
          { resource: 'db:contact', record, bridgeData: stranger, additionalRules },
          'read',
        ),
      );
    }
    expect(rows.filter((r) => checkRule(condition, r) === true).map((r) => r.id)).toEqual(['c1']);
  });

  test('combine factory-level and per-call additionalRules additively and support conditions on record + actor', () => {
    const factoryRules: AdditionalRules = {
      'db:contact': {
        read: scopedToOrg('org-1', {
          rule: { field: 'label', operator: Operator.equals, value: 'public' },
        }),
      },
    };
    const callRules: AdditionalRules = {
      'db:contact': {
        read: scopedToOrg('org-1', {
          rule: {
            all: [
              { field: 'actor:User.id', operator: Operator.exists },
              { field: 'label', operator: Operator.exists },
              { field: 'label', operator: Operator.equals, path: 'actor:User.id' },
            ],
          },
        }),
      },
    };
    const fullMap = mapWith(schemaMap, schema);
    const checkOne = makeRebacCheck(fullMap, { additionalRules: factoryRules });
    const admitted = makeRebacAdmittedRecords(fullMap, { additionalRules: factoryRules });
    const actor = createPermissions();
    const org1 = organization('org-1');
    const rows = [
      { ...contactOf(org1, { label: 'public' }), id: 'public' },
      { ...contactOf(org1, { label: 'stranger' }), id: 'self' },
      { ...contactOf(org1, { label: 'private' }), id: 'private' },
    ];
    const condition = admitted(
      actor,
      { resource: 'db:contact', bridgeData: stranger, additionalRules: callRules },
      'read',
    );
    for (const record of rows) {
      expect(checkRule(condition, record) === true).toBe(
        checkOne(
          actor,
          { resource: 'db:contact', record, bridgeData: stranger, additionalRules: callRules },
          'read',
        ),
      );
    }
    expect(rows.filter((r) => checkRule(condition, r) === true).map((r) => r.id)).toEqual([
      'public',
      'self',
    ]);
  });

  test("add to the record's own permissionRules: either one opens the action", () => {
    const additionalRules: AdditionalRules = {
      'db:contact': {
        read: scopedToOrg('org-1', {
          rule: { field: 'label', operator: Operator.equals, value: 'public' },
        }),
      },
    };
    const org1 = organization('org-1');
    expect(can(contactOf(org1, { label: 'private' }), 'read', additionalRules)).toBe(false);
    expect(
      can(
        contactOf(org1, { label: 'private', permissionRules: { read: true } }),
        'read',
        additionalRules,
      ),
    ).toBe(true);
  });

  test('refuse invalid, negative, cyclic, or out-of-lens additional rules identically in check and admittedRecords', () => {
    const fullMap = mapWith(schemaMap, schema);
    const checkOne = makeRebacCheck(fullMap);
    const admitted = makeRebacAdmittedRecords(fullMap);
    const actor = createPermissions();
    const org1 = organization('org-1');

    const cases: unknown[] = [
      'read',
      { rule: { field: 'label', operator: Operator.notEquals, value: 'x' } },
      { rule: { field: 'secret', operator: Operator.equals, value: 'x' } },
    ];
    for (const rule of cases) {
      const additionalRules = { 'db:contact': { read: rule } } as AdditionalRules;
      expect(() =>
        checkOne(
          actor,
          {
            resource: 'db:contact',
            record: contactOf(org1),
            bridgeData: stranger,
            additionalRules,
          },
          'read',
        ),
      ).toThrow('stored outside the map');
      expect(() =>
        admitted(actor, { resource: 'db:contact', bridgeData: stranger, additionalRules }, 'read'),
      ).toThrow('stored outside the map');
    }

    // Cycle across permissionRules and additionalRules
    expect(() =>
      can(contactOf(org1, { permissionRules: { manage: 'read' } }), 'read', {
        'db:contact': { read: 'manage' },
      }),
    ).toThrow('stored outside the map');

    // Cycle purely inside additionalRules
    const cyclic = { 'db:contact': { read: 'manage', manage: 'read' } } as AdditionalRules;
    expect(() =>
      admitted(
        actor,
        { resource: 'db:contact', bridgeData: stranger, additionalRules: cyclic },
        'read',
      ),
    ).toThrow('stored outside the map');

    // Non-plain source (e.g. legacy callback) or resource entry throws TypeError instead of silently dropping
    expect(() => can(contactOf(org1), 'read', (() => []) as unknown as AdditionalRules)).toThrow(
      TypeError,
    );
    expect(() =>
      can(contactOf(org1), 'read', { 'db:contact': 'everything' } as unknown as AdditionalRules),
    ).toThrow(TypeError);
    expect(() =>
      admitted(
        actor,
        {
          resource: 'db:contact',
          bridgeData: stranger,
          additionalRules: (() => []) as unknown as AdditionalRules,
        },
        'read',
      ),
    ).toThrow(TypeError);
  });

  test('admit paths and grant checks with the same declarative additionalRules', () => {
    const additionalRules: AdditionalRules = {
      'db:contact': { read: scopedToOrg('org-1', true) },
    };
    const paths = pathsWithRules(schemaMap);
    const at = (owner: Row) =>
      paths(
        permix,
        schema,
        { resource: 'db:contact', record: contactOf(owner), bridgeData: stranger, additionalRules },
        'read',
      );
    expect(at(organization('org-1')).length).toBeGreaterThan(0);
    expect(at(organization('org-2'))).toHaveLength(0);

    const fullMap = mapWith(schemaMap, schema);
    const canGrant = makeCanGrantEntitlement(fullMap);
    const entry = {
      resource: 'db:contact',
      anchor: { resource: 'db:organization', id: 'org-1', path: 'organization' },
      actions: { read: true },
    };
    const pseudo = contactOf(organization('org-1'));
    expect(canGrant(permix, entry, pseudo)).toBe(false);
    expect(canGrant(permix, entry, pseudo, additionalRules)).toBe(true);
    expect(
      makeRebacPaths(fullMap)(
        permix,
        { resource: 'db:contact', record: pseudo, additionalRules },
        'read',
      ).length,
    ).toBeGreaterThan(0);
  });
});
