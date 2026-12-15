import { describe, expect, test } from 'bun:test';
import { check as checkRule, Operator } from '@inixiative/json-rules';
import {
  type AdditionalRules,
  createPermissions,
  makeCanGrantEntitlement,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  type PermixLike,
  type Row,
} from '../index';
import { actorData, mapOf, mapWith, type Rules } from './schemaMaps';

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

const baseSchemaMap = mapWith(
  mapOf(
    { 'db:contact': { organization: 'db:organization' } },
    { 'db:organization': ['ownerId'], 'db:contact': ['label'] },
  ),
  schema,
);

const check = makeRebacCheck(baseSchemaMap);
const paths = makeRebacPaths(baseSchemaMap);

const organization = (id: string): Row => ({ id, ownerId: `owner-${id}` });
const contactOf = (owner: Row, fields: Row = {}): Row => ({
  id: 'contact-1',
  organizationId: owner.id,
  organization: owner,
  ...fields,
});

// Tenant-scoped rule: widens db:contact.read only for org-1's contacts.
const org1PublicContacts: AdditionalRules = {
  'db:contact': {
    read: {
      rule: { field: 'organization.id', operator: Operator.equals, value: 'org-1' },
    },
  },
};

describe('declarative additionalRules', () => {
  test('widen only the action and tenant scope they name on per-call subject.additionalRules', () => {
    const can = (record: Row, action: string, resource = 'db:contact', rules?: AdditionalRules) =>
      check(
        permix,
        { resource, record, bridgeData: stranger, ...(rules ? { additionalRules: rules } : {}) },
        action,
      );

    expect(can(contactOf(organization('org-1')), 'read')).toBe(false);
    expect(can(contactOf(organization('org-1')), 'read', 'db:contact', org1PublicContacts)).toBe(
      true,
    );
    expect(can(contactOf(organization('org-1')), 'manage', 'db:contact', org1PublicContacts)).toBe(
      false,
    );
    expect(can(contactOf(organization('org-2')), 'read', 'db:contact', org1PublicContacts)).toBe(
      false,
    );
    expect(can(organization('org-1'), 'read', 'db:organization', org1PublicContacts)).toBe(false);
  });

  test('apply at every resource the walk reaches, not only the entry resource', () => {
    const viaOrgMap = mapWith(
      mapOf(
        { 'db:contact': { organization: 'db:organization' } },
        { 'db:organization': ['ownerId'], 'db:contact': ['label'] },
      ),
      {
        permissions: {
          ...schema.permissions,
          'db:contact': { actions: { read: { rel: 'organization', action: 'read' } } },
        },
      },
    );
    const walked = makeRebacCheck(viaOrgMap);
    const openOrg1: AdditionalRules = {
      'db:organization': {
        read: { rule: { field: 'id', operator: Operator.equals, value: 'org-1' } },
      },
    };
    const at = (owner: Row, additionalRules?: AdditionalRules) =>
      walked(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner),
          bridgeData: stranger,
          ...(additionalRules ? { additionalRules } : {}),
        },
        'read',
      );
    expect(at(organization('org-1'))).toBe(false);
    expect(at(organization('org-1'), openOrg1)).toBe(true);
    expect(at(organization('org-2'), openOrg1)).toBe(false);
  });

  test('compose factory-level and per-call additionalRules additively (OR)', () => {
    const factoryCheck = makeRebacCheck(baseSchemaMap, {
      additionalRules: {
        'db:contact': {
          read: { rule: { field: 'label', operator: Operator.equals, value: 'public' } },
        },
      },
    });
    const perCall: AdditionalRules = {
      'db:contact': {
        read: {
          rule: {
            all: [
              { field: 'actor:User.id', operator: Operator.exists },
              { field: 'label', operator: Operator.exists },
              { field: 'label', operator: Operator.equals, path: 'actor:User.id' },
            ],
          },
        },
      },
    };
    const owner = organization('org-1');
    expect(
      factoryCheck(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner, { label: 'public' }),
          bridgeData: stranger,
        },
        'read',
      ),
    ).toBe(true);
    expect(
      factoryCheck(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner, { label: 'stranger' }),
          bridgeData: stranger,
          additionalRules: perCall,
        },
        'read',
      ),
    ).toBe(true);
    expect(
      factoryCheck(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner, { label: 'private' }),
          bridgeData: stranger,
          additionalRules: perCall,
        },
        'read',
      ),
    ).toBe(false);
  });

  test("add to the record's own permissionRules: either one opens the action", () => {
    const owner = organization('org-1');
    const rules: AdditionalRules = {
      'db:contact': {
        read: { rule: { field: 'label', operator: Operator.equals, value: 'public' } },
      },
    };
    expect(
      check(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner, { label: 'private' }),
          bridgeData: stranger,
          additionalRules: rules,
        },
        'read',
      ),
    ).toBe(false);
    expect(
      check(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner, { label: 'private', permissionRules: { read: true } }),
          bridgeData: stranger,
          additionalRules: rules,
        },
        'read',
      ),
    ).toBe(true);
  });

  test('throw on rules the core refuses and throw TypeError on non-plain sources/entries', () => {
    const owner = organization('org-1');
    const stored =
      (rule: unknown, fields: Row = {}) =>
      () =>
        check(
          permix,
          {
            resource: 'db:contact',
            record: contactOf(owner, fields),
            bridgeData: stranger,
            additionalRules: { 'db:contact': { read: rule as never } },
          },
          'read',
        );
    expect(stored('read')).toThrow('stored outside the map');
    expect(stored({ rule: { field: 'label', operator: Operator.notEquals, value: 'x' } })).toThrow(
      'stored outside the map',
    );
    expect(stored({ rule: { field: 'secret', operator: Operator.equals, value: 'x' } })).toThrow(
      'stored outside the map',
    );
    expect(stored('manage', { permissionRules: { manage: 'read' } })).toThrow(
      'stored outside the map',
    );

    // Hard cut: legacy callback or non-plain resource entry throws TypeError eagerly.
    const legacyCallback = (() => []) as unknown as AdditionalRules;
    expect(() => makeRebacCheck(baseSchemaMap, { additionalRules: legacyCallback })).toThrow(
      TypeError,
    );
    expect(() =>
      makeRebacAdmittedRecords(baseSchemaMap, { additionalRules: legacyCallback }),
    ).toThrow(TypeError);
    expect(() =>
      check(
        permix,
        { resource: 'db:contact', record: contactOf(owner), additionalRules: legacyCallback },
        'read',
      ),
    ).toThrow(TypeError);
    expect(() =>
      check(
        permix,
        {
          resource: 'db:contact',
          record: contactOf(owner),
          additionalRules: { 'db:contact': 'everything' as unknown as Record<string, never> },
        },
        'read',
      ),
    ).toThrow(TypeError);
  });

  test('work identically across paths, canGrantEntitlement, and admittedRecords', async () => {
    const owner = organization('org-1');
    const record = contactOf(owner);
    expect(
      paths(permix, { resource: 'db:contact', record, bridgeData: stranger }, 'read'),
    ).toHaveLength(0);
    expect(
      paths(
        permix,
        {
          resource: 'db:contact',
          record,
          bridgeData: stranger,
          additionalRules: org1PublicContacts,
        },
        'read',
      ).length,
    ).toBeGreaterThan(0);

    const canGrant = makeCanGrantEntitlement(baseSchemaMap);
    const entry = {
      resource: 'db:contact',
      anchor: { resource: 'db:organization', id: 'org-1', path: 'organization' },
      actions: { read: true },
    };
    expect(canGrant(permix, entry, record)).toBe(false);
    expect(canGrant(permix, entry, record, org1PublicContacts)).toBe(true);

    const admitted = makeRebacAdmittedRecords(baseSchemaMap);
    const p = createPermissions();
    const withoutRules = admitted(p, { resource: 'db:contact', bridgeData: stranger }, 'read');
    const withRules = admitted(
      p,
      { resource: 'db:contact', bridgeData: stranger, additionalRules: org1PublicContacts },
      'read',
    );
    expect(checkRule(withoutRules, record)).not.toBe(true);
    expect(checkRule(withRules, record)).toBe(true);
    expect(checkRule(withRules, contactOf(organization('org-2')))).not.toBe(true);
  });
});
