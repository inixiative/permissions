import { describe, expect, expectTypeOf, test } from 'bun:test';
import { check as checkRule, engineGlobals, Operator, toPrisma } from '@inixiative/json-rules';
import {
  type ActionRule,
  createPermissions,
  type EntitlementEntry,
  makeRebacAdmittedRecords,
  makeRebacCheck,
  makeRebacPaths,
  type PermixLike,
  ReflectionRefusal,
  type Row,
  type SchemaMap,
} from '../index';

const document = 'db:Document';
const space = 'db:Space';
const member = 'db:Member';
const text = { kind: 'scalar', type: 'String', isList: false, isRequired: true } as const;
const spaceField = {
  kind: 'object',
  type: 'Space',
  isList: false,
  isRequired: false,
  fromFields: ['spaceId'],
  toFields: ['id'],
} as const;
const models = {
  Space: { fields: { id: text } },
  Document: {
    fields: {
      id: text,
      visibility: text,
      space: spaceField,
      spaceId: { ...text, isRequired: false },
      members: {
        kind: 'object',
        type: 'Member',
        isList: true,
        isRequired: true,
        annotations: { permissions: { down: ['space'] } },
      },
    },
  },
  Member: {
    fields: {
      id: text,
      status: text,
      documentId: text,
      document: { ...spaceField, type: 'Document', fromFields: ['documentId'] },
      space: spaceField,
      spaceId: text,
    },
  },
} as const;

const schema = (read: ActionRule, memberRead: ActionRule = null): SchemaMap => ({
  fieldMaps: { db: { models } },
  permissions: {
    [document]: { actions: { read, manage: null } },
    [member]: { actions: { read: memberRead } },
    [space]: { actions: { read: null } },
  },
});
const inSpace = { rel: 'space', action: 'read' };
const visible = { field: 'visibility', operator: Operator.equals, value: 'public' } as const;
const active = { field: 'status', operator: Operator.equals, value: 'active' } as const;
const someMember = (condition: ActionRule): ActionRule => ({
  rel: 'members',
  arrayOperator: 'any',
  condition,
});
const row = (id: string, spaceId: string | null, visibility = 'private', members: Row[] = []) => ({
  id,
  spaceId,
  visibility,
  space: spaceId === null ? null : { id: spaceId },
  members,
});
const documents = [
  row('a', 's1'),
  row('b', 'S1'),
  row('c', null, 'public'),
  row('d', null, 'Public'),
  row('e', 's1', 'public'),
  row('f', 's2', 'public'),
];

const compare = (schemaMap: SchemaMap, actor: PermixLike, rows: Row[], expected: string[]) => {
  const check = makeRebacCheck(schemaMap);
  const admittedRecords = makeRebacAdmittedRecords(schemaMap);
  const condition = admittedRecords(actor, { resource: document }, 'read');
  const admitted = rows.filter((record) => {
    const allowed = check(actor, { resource: document, record }, 'read');
    expect(checkRule(condition, record) === true).toBe(allowed);
    return allowed;
  });
  expect(admitted.map(({ id }) => id)).toEqual(expected);
  return condition;
};

describe('makeRebacAdmittedRecords', () => {
  test('the three factories share the policy and only the row checks take a record', () => {
    const schemaMap = schema(null);
    const options = { additionalRules: () => [{ read: true }] };
    const check = makeRebacCheck(schemaMap, options);
    const paths = makeRebacPaths(schemaMap, options);
    const admittedRecords = makeRebacAdmittedRecords(schemaMap, options);
    const actor = createPermissions();
    const subject = { resource: document, record: row('a', null) };
    expect(check).not.toHaveProperty('admittedRecords');
    expect(check(actor, subject, 'read')).toBe(true);
    expect(paths(actor, subject, 'read')).toHaveLength(1);
    expect(() => admittedRecords(actor, { resource: document }, 'read')).toThrow(ReflectionRefusal);
  });

  test('reflection rejects a concrete subject, supplied data, and inline rules', () => {
    const admittedRecords = makeRebacAdmittedRecords<typeof document>(schema(null));
    type Target = Parameters<typeof admittedRecords>[1];
    expectTypeOf<Target['resource']>().toEqualTypeOf<typeof document>();
    expectTypeOf<{ resource: typeof document; record: Row }>().not.toMatchTypeOf<Target>();
    expectTypeOf<{
      resource: typeof document;
      bridgeData: Record<string, Row[]>;
    }>().not.toMatchTypeOf<Target>();
    const actor = createPermissions();
    const subject = { resource: document };
    for (const extra of [{ record: row('a', null) }, { bridgeData: {} }, { record: undefined }]) {
      expect(() =>
        Reflect.apply(admittedRecords, undefined, [actor, { ...subject, ...extra }, 'read']),
      ).toThrow(TypeError);
    }
    expect(() =>
      Reflect.apply(admittedRecords, undefined, [actor, subject, { rule: visible }]),
    ).toThrow(TypeError);
  });

  test('direct grants and related rows compose with field rules under ambient string defaults', async () => {
    const actor = createPermissions();
    await actor.setup({ resource: space, id: 's1', actions: { read: true } });
    const schemaMap = schema({ any: [inSpace, { rule: visible }] });
    engineGlobals.with({ string: { caseInsensitive: true, fuzzy: true } }, () => {
      compare(schemaMap, actor, documents, ['a', 'c', 'e', 'f']);
    });
    await actor.setup({ resource: space, actions: { read: true } }, { replace: true });
    compare(schema(inSpace), actor, documents, ['a', 'b', 'e', 'f']);
  });

  test('a single member must meet both requirements, and even an unconditional grant needs an item', async () => {
    const actor = createPermissions();
    await actor.setup({ resource: space, id: 's1', actions: { read: true } });
    const item = (id: string, status: string) => ({ id, status, space: { id } });
    const rows = [
      row('empty', null),
      row('split', null, 'private', [item('s1', 'left'), item('s2', 'active')]),
      row('both', null, 'private', [item('s1', 'active')]),
    ];
    const rule = { all: [inSpace, { rule: active }] };
    compare(schema(someMember(rule)), actor, rows, ['both']);
    compare(schema({ all: [someMember(inSpace), someMember({ rule: active })] }), actor, rows, [
      'split',
      'both',
    ]);
    compare(schema(someMember(true)), actor, rows, ['split', 'both']);
  });

  test('each owner must still allow the same row, at every link', async () => {
    const root = createPermissions();
    const middle = createPermissions();
    const actor = createPermissions();
    const entry: EntitlementEntry = {
      resource: document,
      anchor: { resource: space, id: 's1', path: 'space' },
      actions: { read: true },
      where: visible,
    };
    await root.setup({ resource: document, id: 'e', actions: { read: true } });
    await middle.setup(entry, { owner: root });
    await actor.setup({ ...entry, where: undefined }, { owner: middle });
    compare(schema(null), actor, documents, ['e']);
    await root.setup([], { replace: true });
    compare(schema(null), actor, documents, []);
  });
});

const refuses = (schemaMap: SchemaMap, actor: PermixLike, action = 'read', reason?: string) => {
  const admittedRecords = makeRebacAdmittedRecords(schemaMap);
  let caught: unknown;
  try {
    admittedRecords(actor, { resource: document }, action);
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(ReflectionRefusal);
  const refusal = caught as ReflectionRefusal;
  expect(refusal.path).toEqual(expect.any(String));
  expect(refusal.reason).toEqual(expect.any(String));
  if (reason !== undefined) expect(refusal.reason).toBe(reason);
};

test('an entitlement and its owner are tested on the same list item, including its down path', async () => {
  const owner = createPermissions();
  const actor = createPermissions();
  const entry: EntitlementEntry = {
    resource: member,
    anchor: { resource: space, id: 's1', path: 'space' },
    where: { all: [active, { field: 'id', operator: Operator.in, value: ['m1', 'm2'] }] },
    actions: { read: true },
  };
  await owner.setup({ resource: member, id: 'm1', actions: { read: true } });
  await actor.setup(entry, { owner });
  const item = (id: string, status: string, spaceId = 's1') => ({
    id,
    status,
    space: { id: spaceId },
  });
  const rows = [
    row('split', null, 'private', [item('m1', 'left'), item('m2', 'active')]),
    row('wrong space', null, 'private', [item('m1', 'active', 's2')]),
    row('wrong case', null, 'private', [item('m1', 'Active')]),
    row('admitted', null, 'private', [item('m1', 'active')]),
  ];
  const schemaMap = schema(someMember('read'));
  engineGlobals.with({ string: { caseInsensitive: true, fuzzy: true } }, () => {
    const condition = compare(schemaMap, actor, rows, ['admitted']);
    const plan = toPrisma(condition, { map: { models }, model: 'Document' });
    expect(plan.steps[0]).toMatchObject({
      operation: 'where',
      where: { members: { some: expect.any(Object) } },
    });
  });
  const outside = schema(someMember('read'));
  outside.fieldMaps.db = {
    models: {
      ...models,
      Document: {
        fields: {
          ...models.Document.fields,
          members: {
            ...models.Document.fields.members,
            annotations: { permissions: { down: [] } },
          },
        },
      },
    },
  };
  refuses(outside, actor);
});

test('the owner backs the requested action even if the entitlement grants a stronger action', async () => {
  const owner = createPermissions();
  const actor = createPermissions();
  await owner.setup({ resource: document, id: 'a', actions: { read: true } });
  await actor.setup(
    { resource: document, anchor: { resource: document, id: 'a' }, actions: { manage: true } },
    { owner },
  );
  compare(schema('manage'), actor, documents, ['a']);
  await owner.setup([], { replace: true });
  compare(schema('manage'), actor, documents, []);
  owner.setSuperadmin(true);
  compare(schema('manage'), actor, documents, ['a']);
});

test('a cycle in owners, an opaque owner, and unsupported comparisons never become partial filters', async () => {
  const a = createPermissions();
  const b = createPermissions();
  const grant = {
    resource: document,
    anchor: { resource: document, id: 'a' },
    actions: { read: true },
  };
  await a.setup(grant, { owner: b });
  await b.setup(grant, { owner: a });
  const schemaMap = schema({ any: [true, { rule: visible }] });
  refuses(schemaMap, a);
  await a.setup(grant, { owner: { check: () => true }, replace: true });
  refuses(schemaMap, a);
  await a.setup(
    { ...grant, where: { ...visible, caseInsensitive: true } },
    { owner: createPermissions(), replace: true },
  );
  refuses(schemaMap, a);
});

test('snapshot of the current table follows replace and merge, including literal colon IDs', async () => {
  const actor = createPermissions();
  const rows = [row('id:1', null), row('id:2', null)];
  const schemaMap = schema(null);
  compare(schemaMap, actor, rows, []);
  await actor.setup({ resource: document, id: 'id:1', actions: { read: true } });
  await actor.setup({ resource: document, id: 'id:1', actions: { manage: true } });
  compare(schemaMap, actor, rows, ['id:1']);
  await actor.setup([
    { resource: document, actions: { read: true } },
    { resource: document, id: 'id:1', actions: { read: false } },
  ]);
  compare(schemaMap, actor, rows, ['id:1', 'id:2']);
  await actor.setup([], { replace: true });
  compare(schemaMap, actor, rows, []);
});

test('opaque, callback and stored policies refuse without executing user functions', async () => {
  const actor = createPermissions();
  const schemaMap = schema(null);
  const unexpected = (): never => {
    throw new Error('callback called');
  };
  refuses(schemaMap, { check: unexpected });
  const admittedRecords = makeRebacAdmittedRecords(schemaMap, { additionalRules: unexpected });
  expect(() => admittedRecords(actor, { resource: document }, 'read')).toThrow(ReflectionRefusal);
  const stored = schema(inSpace);
  stored.fieldMaps.db = {
    models: { ...models, Space: { fields: { id: text, permissionRules: text } } },
  };
  refuses(stored, actor);
  await actor.setup({ resource: document, actions: { read: unexpected } });
  refuses(schemaMap, actor);
  await actor.setup(
    [
      { resource: document, id: 'a', actions: { read: true } },
      { resource: space, actions: { read: unexpected } },
    ],
    { replace: true },
  );
  compare(schemaMap, actor, documents, ['a']);
});

test('reserved names and incomplete id metadata refuse, superadmin still bypasses policy after validation', () => {
  const actor = createPermissions();
  for (const name of ['any', 'all', 'toString']) refuses(schema(null), actor, name);
  const schemaMap = schema(null);
  schemaMap.fieldMaps.db = {
    models: { ...models, Document: { fields: { id: { kind: 'scalar', type: 'String' } } } },
  };
  refuses(schemaMap, actor);
  actor.setSuperadmin(true);
  compare(schemaMap, actor, [row('a', null)], ['a']);
  const admittedRecords = makeRebacAdmittedRecords(schemaMap);
  expect(() => admittedRecords(actor, { resource: 'db:Missing' }, 'read')).toThrow();
});

test('empty groups, configured keys, and refusal of keys parsed as paths', async () => {
  const actor = createPermissions();
  compare(schema({ any: [] }), actor, documents, []);
  compare(schema({ all: [] }), actor, [row('a', null)], ['a']);
  await actor.setup({ resource: document, id: 'u', actions: { read: true } });
  const schemaMap = schema(null);
  schemaMap.fieldMaps.db = {
    models: { ...models, Document: { fields: { id: text, uuid: text, 'external.id': text } } },
  };
  try {
    engineGlobals.set('permissions.idField', 'uuid');
    compare(
      schemaMap,
      actor,
      [
        { id: 'a', uuid: 'u' },
        { id: 'u', uuid: 'b' },
      ],
      ['a'],
    );
    engineGlobals.set('permissions.idField', 'external.id');
    refuses(schemaMap, actor);
  } finally {
    engineGlobals.reset();
  }
});

test('refusal never probes a resource callback while collecting id grants', async () => {
  const actor = createPermissions();
  await actor.setup([
    { resource: document, id: 'd1', actions: { read: false } },
    {
      resource: document,
      actions: {
        read: () => {
          throw new Error('unexpected callback');
        },
      },
    },
  ]);
  refuses(schema(null), actor);
});

test('before setup completes and on excessive expansion, reflection refuses', async () => {
  const actor = createPermissions();
  const done = actor.setup({ resource: document, actions: { read: true } });
  refuses(schema(null), actor);
  await done;
  const schemaMap = schema('step0');
  const actions: Record<string, ActionRule> = { read: 'step0' };
  schemaMap.permissions[document] = { actions };
  for (let i = 0; i < 16; i++) {
    const child = `step${i + 1}`;
    actions[`step${i}`] = { any: [child, child] };
  }
  actions.step16 = null;
  refuses(schemaMap, actor);
});

test('relation recursion is not a reason to prune just one option', () => {
  const actor = createPermissions();
  const schemaMap = schema({ any: [{ rule: visible }, { rel: 'parent', action: 'read' }] });
  schemaMap.fieldMaps.db = {
    models: {
      ...models,
      Document: {
        fields: {
          ...models.Document.fields,
          parentId: text,
          parent: { ...spaceField, type: 'Document', fromFields: ['parentId'] },
        },
      },
    },
  };
  refuses(schemaMap, actor);
});

test('a failed action in a group is never treated as a successful JSON Rules error message', () => {
  const actor = createPermissions();
  const schemaMap = schema({
    all: [
      { rule: visible },
      { rule: { field: 'visibility', operator: Operator.in, value: ['public', 'private'] } },
    ],
  });
  compare(schemaMap, actor, documents, ['c', 'e', 'f']);
});

test('invalid or inherited action names retain ordinary check behavior on fallback', () => {
  const actor = createPermissions();
  const check = makeRebacCheck(schema(null));
  for (const name of ['toString', 'constructor', '__proto__']) {
    expect(check(actor, { resource: document, record: row('d', null) }, name)).toBe(false);
  }
});

test('an anchor mutated after setup cannot silently become self-anchored', async () => {
  const owner = createPermissions();
  owner.setSuperadmin(true);
  const actor = createPermissions();
  const entry: EntitlementEntry = {
    resource: document,
    anchor: { resource: document, id: 'a' },
    actions: { read: true },
  };
  await actor.setup(entry, { owner });
  entry.anchor.path = '';
  refuses(schema(null), actor);
});

test('even non-enumerable coercion options prevent reflection', () => {
  const rule = Object.defineProperty({ ...visible }, 'coerceType', { value: 'String' });
  refuses(schema({ rule }), createPermissions());
});

test('a grant-only lookup needs no relation expansion for an unused deep model', async () => {
  const chain = Object.fromEntries(
    Array.from({ length: 23 }, (_, i) => [
      `Layer${i}`,
      {
        fields: {
          id: text,
          ...(i === 22 ? {} : { spaceId: text, space: { ...spaceField, type: `Layer${i + 1}` } }),
        },
      },
    ]),
  );
  const schemaMap: SchemaMap = { fieldMaps: { db: { models: chain } }, permissions: {} };
  const check = makeRebacCheck(schemaMap);
  const admittedRecords = makeRebacAdmittedRecords(schemaMap);
  const actor = createPermissions();
  expect(admittedRecords(actor, { resource: 'db:Layer0' }, 'read')).toBe(false);
  const owner = createPermissions();
  owner.setSuperadmin(true);
  await actor.setup(
    {
      resource: 'db:Layer0',
      anchor: { path: 'space', resource: 'db:Layer1', id: 'y' },
      actions: { read: true },
    },
    { owner },
  );
  const record = { id: 'x', spaceId: 'y', space: { id: 'y', spaceId: null, space: null } };
  expect(check(actor, { resource: 'db:Layer0', record }, 'read')).toBe(true);
  const condition = admittedRecords(actor, { resource: 'db:Layer0' }, 'read');
  expect(checkRule(condition, record)).toBe(true);
  actor.setSuperadmin(true);
  expect(admittedRecords(actor, { resource: 'db:Layer0' }, 'read')).toBe(true);
});

test('a delegated grant reads unrelated rows only once per reflection', async () => {
  const actor = createPermissions();
  await actor.setup([
    { resource: document, id: 'a', actions: { manage: true } },
    ...Array.from({ length: 2100 }, (_, i) => ({
      resource: space,
      id: String(i),
      actions: { read: true },
    })),
  ]);
  const delegated = schema('edit');
  delegated.permissions[document] = {
    actions: {
      read: 'edit',
      edit: 'publish',
      publish: 'manage',
      manage: null,
    },
  };
  expect(compare(delegated, actor, documents, ['a'])).toEqual(
    compare(schema('manage'), actor, documents, ['a']),
  );
});

test('reflection folds repeated clauses and nested groups without crossing a list boundary', () => {
  const actor = createPermissions();
  const published = { rule: visible };
  const first = { rule: { field: 'id', operator: Operator.equals, value: 'a' } };
  const last = { rule: { field: 'id', operator: Operator.equals, value: 'f' } };
  const nested = schema({ any: [first, { any: [published, first, last] }, false] });
  const flat = schema({ any: [first, published, last] });
  const ids = ['a', 'c', 'e', 'f'];
  expect(compare(nested, actor, documents, ids)).toEqual(compare(flat, actor, documents, ids));
  const overlap = schema({ all: [published, { all: [last, published] }] });
  expect(compare(overlap, actor, documents, ['f'])).toEqual(
    compare(schema({ all: [published, last] }), actor, documents, ['f']),
  );
});

test('unrelated empty suffixes do not disable reflection and colons in row IDs survive', async () => {
  const actor = createPermissions();
  await actor.setup([
    { resource: document, id: 'org:1', actions: { read: true } },
    { resource: 'db:Documents', id: '1', actions: { read: true } },
    { resource: 'db:Other:', actions: { read: true } },
    { resource: document, id: 'org:2', actions: { read: true } },
    { resource: space, actions: { read: true } },
    { resource: document, id: 'org:3', actions: { read: true } },
  ]);
  compare(
    schema(null),
    actor,
    ['org:1', '1', 'org:2', 'org:3'].map((id) => ({ id })),
    ['org:1', 'org:2', 'org:3'],
  );
});

test('unqualified resources cannot silently reflect a scoped grant as false', async () => {
  const actor = createPermissions();
  await actor.setup([{ resource: 'Document', id: 'a', actions: { read: true } }]);
  const admittedRecords = makeRebacAdmittedRecords(schema(null));
  expect(() => admittedRecords(actor, { resource: 'Document' }, 'read')).toThrow();
});

test('unknown keys on an entitlement logical group throw ReflectionRefusal', async () => {
  const owner = createPermissions();
  await owner.setup({ resource: document, actions: { read: true } });
  const actor = createPermissions();
  await actor.setup(
    {
      anchor: { resource: space, id: 's1', path: 'space' },
      resource: document,
      actions: { read: true },
      where: { all: [visible], unknownKey: true } as unknown as typeof visible,
    },
    { owner },
  );
  refuses(schema(null), actor, 'read', 'unsupported rule metadata');
});

test('entitlement anchor path through a hydrate:false relation throws ReflectionRefusal', async () => {
  const owner = createPermissions();
  await owner.setup({ resource: document, actions: { read: true } });
  const actor = createPermissions();
  await actor.setup(
    {
      anchor: { resource: space, id: 's1', path: 'unhydratedSpace' },
      resource: document,
      actions: { read: true },
    },
    { owner },
  );
  const unhydratedSchema: SchemaMap = {
    fieldMaps: {
      db: {
        models: {
          ...models,
          Document: {
            fields: {
              ...models.Document.fields,
              unhydratedSpace: {
                ...spaceField,
                annotations: { permissions: { hydrate: false } },
              },
            },
          },
        },
      },
    },
    permissions: {
      [document]: { actions: { read: null } },
      [space]: { actions: { read: null } },
    },
  };
  refuses(unhydratedSchema, actor, 'read', 'unsupported relation unhydratedSpace');
});

test('required enum columns reflect with exact equals and in comparisons', () => {
  const enumSchema: SchemaMap = {
    fieldMaps: {
      db: {
        models: {
          ...models,
          Document: {
            fields: {
              ...models.Document.fields,
              ownerModel: {
                kind: 'enum',
                type: 'OwnerModel',
                values: ['User', 'Organization', 'Space'],
                isList: false,
                isRequired: true,
              },
            },
          },
        },
      },
    },
    permissions: {
      [document]: {
        actions: {
          read: {
            any: [
              { rule: { field: 'ownerModel', operator: Operator.equals, value: 'User' } },
              {
                rule: {
                  field: 'ownerModel',
                  operator: Operator.in,
                  value: ['Organization', 'Space'],
                },
              },
            ],
          },
        },
      },
      [space]: { actions: { read: null } },
    },
  };
  const enumRows = [
    { id: 'u', ownerModel: 'User' },
    { id: 'o', ownerModel: 'Organization' },
    { id: 's', ownerModel: 'Space' },
    { id: 'x', ownerModel: 'Other' },
  ];
  compare(enumSchema, createPermissions(), enumRows, ['u', 'o', 's']);

  const unknownEnumSchema: SchemaMap = {
    ...enumSchema,
    permissions: {
      ...enumSchema.permissions,
      [document]: {
        actions: {
          read: { rule: { field: 'ownerModel', operator: Operator.equals, value: 'Bogus' } },
        },
      },
    },
  };
  refuses(unknownEnumSchema, createPermissions(), 'read', 'unknown enum value Bogus');
});

test('required scalar columns marked @permissions(pseudoField: true) still reflect', () => {
  const pseudoFieldSchema: SchemaMap = {
    fieldMaps: {
      db: {
        models: {
          ...models,
          Document: {
            fields: {
              ...models.Document.fields,
              visibility: { ...text, annotations: { permissions: { pseudoField: true } } },
            },
          },
        },
      },
    },
    permissions: {
      [document]: { actions: { read: { rule: visible } } },
      [space]: { actions: { read: null } },
    },
  };
  compare(pseudoFieldSchema, createPermissions(), documents, ['c', 'e', 'f']);
});

test('entitlement where on a 23-level deep model reflects without expanding unrelated trees', async () => {
  const chain = Object.fromEntries(
    Array.from({ length: 23 }, (_, i) => [
      `Layer${i}`,
      {
        fields: {
          id: text,
          visibility: text,
          ...(i === 22 ? {} : { spaceId: text, space: { ...spaceField, type: `Layer${i + 1}` } }),
        },
      },
    ]),
  );
  const deepSchema: SchemaMap = { fieldMaps: { db: { models: chain } }, permissions: {} };
  const owner = createPermissions();
  owner.setSuperadmin(true);
  const actor = createPermissions();
  await actor.setup(
    {
      resource: 'db:Layer0',
      anchor: { path: 'space', resource: 'db:Layer1', id: 's1' },
      where: visible,
      actions: { read: true },
    },
    { owner },
  );
  const admittedRecords = makeRebacAdmittedRecords(deepSchema);
  const condition = admittedRecords(actor, { resource: 'db:Layer0' }, 'read');
  expect(checkRule(condition, { id: '1', visibility: 'public', space: { id: 's1' } })).toBe(true);
  expect(checkRule(condition, { id: '2', visibility: 'private', space: { id: 's1' } })).not.toBe(
    true,
  );
});
