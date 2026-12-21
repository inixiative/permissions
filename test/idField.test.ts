import { afterEach, describe, expect, test } from 'bun:test';
import { engineGlobals } from '@inixiative/globals';
import { type ActionRule, createPermissions, makeRebacCheck, type SchemaMap } from '../index';
import { checkWithRules, mapOf, type Rules, stringColumn } from './schemaMaps';

const schema: Rules = {
  permissions: {
    'db:organization': { actions: { manage: null } },
    'db:document': { actions: { manage: { rel: 'organization', action: 'manage' } } },
  },
};

const check = checkWithRules(
  mapOf({ 'db:document': { organization: 'db:organization' } }, { 'db:organization': ['uuid'] }),
);

const granted = async (id: string) => {
  const permix = createPermissions();
  await permix.setup([{ resource: 'db:organization', id, actions: { manage: true } }]);
  return permix;
};

afterEach(() => engineGlobals.reset());

describe('permissions.idField', () => {
  test('defaults to id', () => {
    expect(engineGlobals.get('permissions.idField')).toBe('id');
  });

  test('a grant keyed by the set idField hits the record carrying it, through a walk too', async () => {
    engineGlobals.set('permissions.idField', 'uuid');
    const permix = await granted('o-uuid');
    const organization = { id: 7, uuid: 'o-uuid' };
    expect(
      check(permix, schema, { resource: 'db:organization', record: organization }, 'manage'),
    ).toBe(true);
    expect(
      check(permix, schema, { resource: 'db:document', record: { organization } }, 'manage'),
    ).toBe(true);
  });

  test('unset, the grant is keyed by id and a uuid-keyed grant misses', async () => {
    const organization = { id: 'org-7', uuid: 'o-uuid' };
    const record = { resource: 'db:organization', record: organization };
    expect(check(await granted('o-uuid'), schema, record, 'manage')).toBe(false);
    expect(check(await granted('org-7'), schema, record, 'manage')).toBe(true);
  });

  test('non-string id values are not stringified to match string grants', async () => {
    const record = { resource: 'db:organization', record: { id: 7 } };
    expect(check(await granted('7'), schema, record, 'manage')).toBe(false);
  });

  test('scoped with engineGlobals.with, any field name: _id', async () => {
    const permix = await granted('mongo-1');
    const seen = engineGlobals.with({ 'permissions.idField': '_id' }, () =>
      check(permix, schema, { resource: 'db:organization', record: { _id: 'mongo-1' } }, 'manage'),
    );
    expect(seen).toBe(true);
  });

  test('a record without the idField has no id and only resource-wide grants reach it', async () => {
    engineGlobals.set('permissions.idField', 'uuid');
    const record = { resource: 'db:organization', record: { id: 'o-uuid' } };
    expect(check(await granted('o-uuid'), schema, record, 'manage')).toBe(false);
  });

  test('one check judges a rule again under another idField, in turn and at the same time', async () => {
    const nullBesideId: ActionRule = {
      rule: {
        all: [
          { field: 'id', operator: 'exists' },
          { field: 'other', operator: 'equals', value: null },
        ],
      },
    };
    const schemaMap: SchemaMap = {
      fieldMaps: {
        db: {
          models: {
            Doc: { fields: { id: stringColumn, uuid: stringColumn, other: stringColumn } },
          },
        },
      },
      permissions: { 'db:Doc': { actions: { read: nullBesideId } } },
    };
    const named = makeRebacCheck(schemaMap);
    // Its own rule is valid under either field, so only the inline rule can be refused.
    const inline = makeRebacCheck({
      ...schemaMap,
      permissions: { 'db:Doc': { actions: { read: null } } },
    });
    const permix = createPermissions();
    const subject = {
      resource: 'db:Doc' as const,
      record: { id: 'd1', uuid: 'u1', other: null },
    };

    for (const [read, asked] of [
      [named, 'read'],
      [inline, nullBesideId],
    ] as const) {
      const readsUnder = (idField: string) =>
        engineGlobals.withAsync({ 'permissions.idField': idField }, async () => {
          await Promise.resolve();
          return read(permix, subject, asked);
        });
      expect(await readsUnder('id')).toBe(true);
      // Under `uuid` the null check has no `exists` on its row's key beside it.
      await expect(readsUnder('uuid')).rejects.toThrow(/well-formed positive rule/);
      const [underId, underUuid] = await Promise.allSettled([readsUnder('id'), readsUnder('uuid')]);
      expect(underId).toMatchObject({ status: 'fulfilled', value: true });
      expect(underUuid.status).toBe('rejected');
    }
  });
});
