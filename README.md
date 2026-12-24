# @inixiative/permissions

> One of the [inixiative](https://www.inixiative.com) building blocks. Stop rediscovering what you need to build. See [all the projects](https://github.com/inixiative).

**In-process TypeScript authorization over your own database rows: role-based (RBAC), relationship-based (ReBAC), attribute-based (ABAC), and rule-based (RuBAC) access control in one serializable rule language, with bidirectional reflection, schema-driven hydration, and live-verified anchored entitlements.**

No authorization daemon. No tuple store to sync. No consistency tokens. An allowed 6-hop walk runs in 9.9 µs, and a 3-hop lookup across 10,000 entitlements on the same resource stays flat at 25.0 µs. MIT licensed.

[Compare against 10 other authorization systems](./COMPARISON.md) | [Full technical reference](./docs/REFERENCE.md) | [Verb catalog](./docs/VERBS.md)

## Four questions from one schema

One `SchemaMap` (your generated field maps, optional [false-polymorphism registries](#false-polymorphic-owners-with-real-foreign-keys), [cross-source bridges](./docs/REFERENCE.md#bridges-cross-source-rel-walks), and action rules) answers all four authorization questions:

| Question | Function | Result |
| --- | --- | --- |
| Can Alice read this document? | [`makeRebacCheck`](./docs/REFERENCE.md#the-check-engine) | Boolean allow or deny on one hydrated record. |
| Which documents can Alice read? | [`makeRebacAdmittedRecords`](#querying-what-can-i-read-makerebacadmittedrecords) | A `@inixiative/json-rules` `Condition` compiled into a Prisma or SQL filter. |
| Who can read this document? | [`makeRebacAdmittedActors`](#querying-who-can-read-this-record-makerebacadmittedactors) | An `ActorRequirement` plus `entitlementCandidates` for your app to query and confirm. |
| Which entitlements let Alice read it? | [`makeRebacPaths`](#every-path-makerebacpaths) | Every chain of entitlement `ref` strings behind each admitting path. |

`makeRebacCheck`, `makeRebacPaths`, `makeCanGrantEntitlement`, and `makeRebacAdmittedActors` run the same engine walk. `makeRebacAdmittedRecords` is a dedicated forward reflector over the same checked schema map and is tested for equivalence against `makeRebacCheck`.

## Install

```bash
bun add @inixiative/permissions @inixiative/json-rules @inixiative/globals
# or
npm install @inixiative/permissions @inixiative/json-rules @inixiative/globals
```

`@inixiative/json-rules` (`^4.15.5`) and `@inixiative/globals` (`^0.1.0`) are peer dependencies. `@inixiative/field-map` installs automatically as a direct dependency.

If you use Prisma, generate your typed `FieldMap` from the generated Prisma client (run after `prisma generate`):

```bash
bunx field-map generate --client src/generated/client --out src/generated/prismaMap.gen.ts
```

## One recursive JSON algebra

Every action on a resource maps to an `ActionRule`: a plain JSON value combining role delegation (string action names), relation walks (`{ rel, action }`), child-list walks (`{ rel, arrayOperator: 'any', condition }`), attribute and actor predicates (`{ rule }`), and arbitrary `any` / `all` nesting. Action names are yours; the engine imposes no role ladder.

```ts
import { Operator } from '@inixiative/json-rules';
import { createPermissions, makeRebacCheck, type SchemaMap } from '@inixiative/permissions';
import { prismaMap } from './generated/prismaMap.gen'; // written by `bunx field-map generate`

const schemaMap: SchemaMap = {
  fieldMaps: { db: prismaMap },
  permissions: {
    'db:Organization': {
      actions: {
        own: null, // terminal: granted only via permix roles, entitlements, or row rules
        manage: 'own', // own implies manage, manage implies read
        read: 'manage',
      },
    },
    'db:Document': {
      actions: {
        manage: { rel: 'space.organization', action: 'manage' }, // multi-hop to-one walk
        read: {
          any: [
            'manage',
            {
              all: [
                { rule: { field: 'isPublic', operator: Operator.equals, value: true } },
                { rule: { field: 'status', operator: Operator.in, value: ['published', 'archived'] } },
              ],
            },
            { rel: 'space.organization', action: 'read' },
          ],
        },
      },
    },
  },
};

const check = makeRebacCheck(schemaMap);

// Install Alice's role grant on organization `o1`
const alicePermix = createPermissions();
await alicePermix.setup([{ resource: 'db:Organization', id: 'o1', actions: { read: true } }]);

const doc = {
  id: 'd1',
  isPublic: false,
  status: 'draft',
  classification: 'public',
  permissionRules: null,
  space: { id: 's1', organization: { id: 'o1' } },
};
check(alicePermix, { resource: 'db:Document', record: doc }, 'read'); // true
```

Three invariants govern every rule across schemas, stored overrides, entitlements, and reflection:

- **Guarded exclusions.** Schema actions, row `permissionRules`, tenant `additionalRules` and entitlement `where` accept literal `notEquals` and `notIn` only beside a plain `exists` on the same local scalar field in the condition’s outer `all`. Missing and null values fail that branch. [Keep tenant scope and actor checks outside the filter.](./docs/REFERENCE.md#guarded-exclusions)
- **Exact strings everywhere.** Every check, grant check, and reflected condition forces `caseInsensitive: false` and `fuzzy: false` regardless of application globals.
- **Serializable policy data.** Schema rules, role grants, entitlements, row rules, tenant rules, and reflected conditions are plain JSON with zero closures. Direct `permix` grants in code may still use callback functions, which static reflection refuses with `callback_grant`.

## Automatic batched hydration

`makeRebacCheck` never opens a database connection; it walks relation fields already attached to the record you pass in. Writing per-action Prisma `include` shapes by hand drifts fast and silently denies when a relation is forgotten.

`makeHydrator` derives the full to-one ownership closure from the same `FieldMap` your checks read. It walks breadth-first, layer by layer, deduplicating keys across layers and across all records of `hydrateMany`, and calls your single `loadMany(resource, wheres, down)` callback once per batch. Return an array of the **same length and positional order** as `wheres`, with `null` where no row exists. `loadMany` is also your cache seam (for example, Redis `MGET` before Prisma `findMany`).

```ts
import { makeHydrator, prismaIncludeOfDown } from '@inixiative/permissions';
import { prismaMap } from './generated/prismaMap.gen';

const { hydrate, hydrateMany } = makeHydrator({
  mapName: 'db',
  fieldMap: prismaMap,
  loadMany: async (resource, wheres, down) => {
    // Query your DB or cache for `resource` matching `wheres` with `include: prismaIncludeOfDown(down)`
    const rows = await fetchRowsByWhere(resource, wheres, prismaIncludeOfDown(down));
    return alignRowsToWheres(wheres, rows); // same length and order as `wheres`, `null` for misses
  },
});

const hydratedDoc = await hydrate('db:Document', await prisma.document.findFirstOrThrow({ where: { id: 'd1' } }));
check(alicePermix, { resource: 'db:Document', record: hydratedDoc }, 'read');
```

See [Helper: hydration (Prisma example)](./docs/REFERENCE.md#helper-hydration-prisma-example) for the complete Prisma delegate and composite-key adapter. The hydrator overwrites every followed relation and declared list with the rows `loadMany` returned, so a request body spread into a record cannot spoof its own parent or collaborator list. Tag any non-ownership relation with `/// @permissions(hydrate: false)` in `schema.prisma` to keep it out of hydration and out of the rule lens.

## Looking down into child tables

Most ReBAC engines walk up foreign keys or require mirroring every child row as a graph tuple. When access depends on a child or junction table ("Can Alice read this document? Is she an active collaborator on it?"), annotate the list field in `schema.prisma`:

```prisma
model Document {
  id            String                 @id
  /// @permissions(down: [user])
  collaborators DocumentCollaborator[]
}

model DocumentCollaborator {
  id         String    @id
  documentId String
  userId     String
  revokedAt  DateTime?
  document   Document  @relation(fields: [documentId], references: [id])
  user       User      @relation(fields: [userId], references: [id])
}
```

Running `bunx field-map generate` copies `/// @permissions(down: [...])` from the generated Prisma client into `prismaMap`. `prismaIncludeOfDown(down)` loads the list and its declared paths in the same `loadMany` query. The rule crosses the list with `{ rel, arrayOperator: 'any', condition }`:

```ts
'db:Document': {
  actions: {
    read: {
      rel: 'collaborators',
      arrayOperator: 'any',
      condition: {
        all: [
          {
            rule: {
              all: [
                { field: 'id', operator: Operator.exists },
                { field: 'revokedAt', operator: Operator.equals, value: null },
              ],
            },
          },
          { rel: 'user', action: 'operate' },
        ],
      },
    },
  },
},
'db:Comment': {
  actions: {
    read: { rel: 'document', action: 'read' },
  },
},
```

`down` must list every relation hop walked under an item (here `user`, assuming `db:User.operate` stops at the user's grant table; if `operate` walked a further relation, that segment goes in `down` too). `validateSchemaMap` and the first use of a check both reject undeclared hops. Only `arrayOperator: 'any'` is allowed because `all`, `none`, or counts would pass on an empty or unloaded list. A list arm's `rel` also accepts a followed to-one prefix (such as `rel: 'document.collaborators'` on `db:Comment`) across check, paths, and both reflectors.

## False-polymorphic owners with real foreign keys

Relational schemas often store polymorphic ownership with one discriminator column (`ownerModel`) and one nullable foreign key per owner type (`organizationId`, `spaceId`, `userId`), keeping real database foreign keys and `CHECK` constraints intact.

Declare those axes once in a `PolymorphismRegistry` and generate exhaustive, positive fan-out rules with `makeKindRules`:

```ts
import { makeKindRules, type PolymorphismRegistry, type SchemaMap } from '@inixiative/permissions';

const polymorphismRegistry: PolymorphismRegistry = {
  Document: {
    axes: [
      {
        field: 'ownerModel',
        fkMap: {
          Organization: ['organizationId'],
          Space: ['spaceId'],
          User: ['userId'],
        },
      },
    ],
  },
};

const shape = {
  fieldMaps: { db: prismaMap },
  polymorphismRegistries: { db: polymorphismRegistry },
} satisfies Omit<SchemaMap, 'permissions'>;

const kind = makeKindRules(shape);

// Expands to plain JSON `any` branches, each checking `ownerModel` before walking its own relation
const documentManage = kind.ruleActionThroughEachKind('db:Document', 'ownerModel', 'manage');
```

Use `kind.ruleForEachKind` when each owner kind needs a different branch (for example, matching a caller row through a [supplied map](./docs/REFERENCE.md#supplied-maps-data-the-call-gives-who-is-acting-for-one) via `ruleFieldEqualsPath`). Unknown kinds throw when the rule is built.

## Runtime per-row and tenant rules

Because every rule is JSON, tenants can add custom access rules at runtime without a deploy or policy-bundle push:

- **Per-row `permissionRules`:** A record's own JSON column (`action -> ActionRule`) merges additively (`OR`) with the schema rule. It can open access on that record, never revoke an existing grant.
- **Tenant-wide `additionalRules`:** Pass a declarative resource-keyed `AdditionalRules` map on `subject.additionalRules` (`canGrantEntitlement`: 4th argument) or on factory options to merge tenant-scoped rules across `check`, `paths`, `canGrantEntitlement`, `admittedRecords`, and `admittedActors`.

Validate any user-authored rule before saving it with `validateActionRule`:

```ts
import { Operator } from '@inixiative/json-rules';
import { validateActionRule, type ActionRule, type AdditionalRules } from '@inixiative/permissions';

const tenantRules: AdditionalRules = {
  'db:Document': {
    read: { rule: { field: 'classification', operator: Operator.equals, value: 'internal' } },
  },
};

const proposedRule: ActionRule = { rel: 'space.organization', action: 'read' };

const result = validateActionRule(proposedRule, {
  schemaMap,
  resource: 'db:Document',
  action: 'read',
  rowRules: doc.permissionRules,
  additionalRules: [tenantRules['db:Document']!], // action-keyed maps for this resource
});
// { ok, errors }: catches malformed rules, unguarded negations, self-delegation cycles, and reads outside the lens
```

Every stored rule is judged against a schema-derived [relation lens](./docs/REFERENCE.md#what-a-rule-may-read-the-relation-lens) built from your `FieldMap`: undeclared lists, `hydrate: false` relations, unfollowed back-relations, relation cycles, and unknown fields are rejected (for example, `{ rel: 'auditLogs', action: 'read' }` fails if `auditLogs` is not a declared list or followed to-one relation). Scalar columns on any reachable record model (including followed relations such as `db:User`) remain readable for ABAC; to keep a sensitive column unreachable, tag its relation `hydrate: false` or exclude the column from the generated or supplied `FieldMap`. UI editors use `lensesAtRow` and `permissionRuleOptions` to offer only what `check` accepts.

## Scope a document grant with an anchor

Static ACLs and raw token scopes break when a resource moves between tenants, when an intermediate grantor loses access, or when a caller wants to delegate a filtered slice of future records.

An **entitlement** is a serializable grant with four parts: the target `resource` and `actions`, an `anchor` reached from the record along `path`, an optional `where` filter, and an optional `ref` for attribution.

```ts
import { Operator } from '@inixiative/json-rules';
import { createPermissions, type EntitlementEntry } from '@inixiative/permissions';

const partnerShare: EntitlementEntry = {
  resource: 'db:Document',
  actions: { read: true },
  anchor: { resource: 'db:Organization', id: 'o1', path: 'space.organization' },
  where: { field: 'classification', operator: Operator.equals, value: 'public' },
  ref: 'partner-share-42',
};

// Install Bob's entitlement bound to its grantor (`alicePermix`)
const bobPermix = createPermissions();
await bobPermix.setup([partnerShare], { owner: alicePermix });
```

- **`anchor` + `path`:** From a document, the engine follows `space.organization` to confirm it reaches `db:Organization` `o1`. The grant gives Bob no access to the space or organization itself. If a document moves to another organization, the path stops reaching `o1` on the next check. Omit `path` to anchor on a single record.
- **Narrowing with `where`.** Narrow any entitlement with positive conditions over the record and its hydrated parents, plus guarded exclusions on the record itself. When Bob delegates a narrower slice to a third party, `delegatedWhere(partnerShare.where, addedCondition)` preserves every held conjunct flat inside `all` so downstream delegates can only narrow.
- **Write-time proof over future records (`makeCanGrantEntitlement`):** Before saving `partnerShare`, build stand-in records with `pseudoRecordsOfEntitlement(schemaMap, partnerShare, hydratedOrg)` (one per polymorphic kind admitted by the anchor and positive conditions, with unknown IDs below the anchor) and check every stand-in with `makeCanGrantEntitlement(schemaMap)(alicePermix, partnerShare, standIn)` under no actor context, proving Alice holds `read` for every future matching document before storing the entitlement.
- **Live multi-hop grantor re-verification:** Because `bobPermix` installs `partnerShare` with `{ owner: alicePermix }`, every read by Bob re-walks `alicePermix` on the real document (and recursively up any further grantor links, such as `organization -> Alice -> Bob`). Demote Alice or move the document and Bob's access stops on the next check without revoking or backfilling rows.

### Exclude values from one entitlement

To share public documents from every current and future project except two, keep the original conditions and add the exclusions with `delegatedWhere`. The example assumes the document map has a string `projectId` column.

```ts
import { delegatedWhere } from '@inixiative/permissions';

const share: EntitlementEntry = {
  ...partnerShare,
  where: delegatedWhere(partnerShare.where,
    { field: 'projectId', operator: Operator.exists },
    { field: 'projectId', operator: Operator.notIn, value: ['p1', 'p2'] },
  ),
};
```

The outer `all` must contain a plain `exists` on the same field as each `notEquals` or `notIn`. A missing or null project ID fails. The anchor and grantor still have to match. Another grant can independently allow the same document. Use positive `in` when new values should require approval. See the [field and delegation rules](./docs/REFERENCE.md#granting-one).

### Every path: `makeRebacPaths`

`makeRebacCheck` stops at the first admitting grant. When you need attribution (audit logs, billing, or selecting which entitlement path to route through), `makeRebacPaths` runs the same walk without short-circuiting and returns every chain of entitlement `ref` values, holder first:

```ts
import { makeRebacPaths } from '@inixiative/permissions';

const paths = makeRebacPaths(schemaMap, { limit: 20 });
paths(bobPermix, { resource: 'db:Document', record: doc }, 'read');
// [[['partner-share-42']]]
// Direct role grant: [[]]   |   Denied: []   |   Link with no ref: [[['partner-share-42', null]]]
```

`makeRebacPaths` is non-empty when and only when `makeRebacCheck` returns `true`, and throws `PathLimitError` if admissions exceed `limit`.

## Forward and reverse reflection

### Querying "what can I read": `makeRebacAdmittedRecords`

Reflect an actor's permissions into a `@inixiative/json-rules` `Condition`, compile it with `toPrisma` (or `toWhereSql` when no whole-JSON `rowRuleShapes` guard is emitted), and pass the resulting `where` straight into your database query:

```ts
import { executePrismaPlan, toPrisma } from '@inixiative/json-rules';
import { makeRebacAdmittedRecords } from '@inixiative/permissions';

const admittedRecords = makeRebacAdmittedRecords(schemaMap, {
  onInvalidStoredRule: ({ resource, action, source, error }) => {
    console.warn('Quarantined invalid stored rule', { resource, action, source, error });
  },
});

// Distinct non-null `permissionRules` JSON values currently stored on the `Document` table
const distinctDocumentPermissionRules = await fetchDistinctDocumentPermissionRules();

const condition = admittedRecords(
  bobPermix,
  {
    resource: 'db:Document',
    additionalRules: tenantRules,
    rowRuleShapes: { 'db:Document': distinctDocumentPermissionRules }, // omit to fail closed
  },
  'read',
);

const plan = toPrisma(condition, { map: prismaMap, model: 'Document' });
const where = await executePrismaPlan(plan, prisma);
const docs = await prisma.document.findMany({ where });
```

- `relationDelegationResources(schemaMap, resource, action)` tells you which tables' stored rules to fetch ahead of reflection.
- Two or more id-keyed grants on one resource collapse into one `in` leaf instead of an oversized `OR`.
- `onInvalidStoredRule` quarantines one corrupt stored row/tenant rule (treating it as `false`, fail-closed) without breaking global list queries.
- Whenever exact static reflection is impossible (`row_permission_rules`, `callback_grant`, `cross_source_bridge`, `cycle`, `opaque_permix`, or `unsupported_condition` such as a non-string primary key), reflection throws `ReflectionRefusal` with a typed `code` and `path`.
- For filters Prisma's `where` grammar cannot express (such as cross-column or computed SQL predicates), compile the same reflected condition with [`@inixiative/prisma-raw-where`](https://github.com/inixiative/prisma-raw-where).

### Querying "who can read this record": `makeRebacAdmittedActors`

Given one hydrated record, reflect the inverse question (access lists, share dialogs, notification recipients) into an exact, entitlement-free `ActorRequirement` (`boolean | { grant } | { rule } | { any } | { all }`) plus a flat superset of `entitlementCandidates`:

```ts
import { makeRebacAdmittedActors } from '@inixiative/permissions';

const admittedActors = makeRebacAdmittedActors(schemaMap);

const { requirement, entitlementCandidates } = admittedActors(
  { resource: 'db:Document', record: doc },
  'read',
);
// For a private draft document `d1` under org `o1`, `requirement` is:
// {
//   any: [
//     { grant: { resource: 'db:Document', action: 'read', id: 'd1' } },
//     { grant: { resource: 'db:Document', action: 'manage', id: 'd1' } },
//     { grant: { resource: 'db:Organization', action: 'manage', id: 'o1' } },
//     { grant: { resource: 'db:Organization', action: 'own', id: 'o1' } },
//     { grant: { resource: 'db:Organization', action: 'read', id: 'o1' } },
//   ],
// }
```

Your app translates `requirement` into its own role/user query, loads distinct holders matching `entitlementCandidates`, and confirms each candidate holder on `doc` through `makeRebacCheck` (which re-verifies every entitlement `where`, actor condition, and live grantor chain). Because the walk models no superadmin bypass, include superadmins at the app layer. See [Querying "who can read this record"](./docs/REFERENCE.md#querying-who-can-read-this-record-makerebacadmittedactors) for partial `bridgeData` and the full two-pass confirmation loop.

## How it composes

`@inixiative/permissions` is one piece of a composable TypeScript stack where every package shares the same JSON rule format and generated field maps:

- [`@inixiative/field-map`](https://github.com/inixiative/field-map): generates `FieldMap` metadata and `@permissions(...)` annotations from the generated Prisma client.
- [`@inixiative/json-rules`](https://github.com/inixiative/json-rules): provides the positive predicate algebra, lens validation, [cross-source bridges](./docs/REFERENCE.md#bridges-cross-source-rel-walks), `toPrisma`, and `toWhereSql`.
- [`@inixiative/prisma-raw-where`](https://github.com/inixiative/prisma-raw-where): executes reflected conditions that need SQL beyond Prisma's generated `where` API.
- [`@inixiative/globals`](https://github.com/inixiative/globals): configures `permissions.idField` (`id` by default, or `uuid` / `_id`).
- [`@inixiative/rules-builder`](https://github.com/inixiative/rules-builder): UI editor constrained by `lensesAtRow`, `relationHopsFrom`, and `permissionRuleOptions`.
- [`@inixiative/signet`](https://github.com/inixiative/signet): carries anchored entitlements alongside response and event-stream lenses for scoped tokens and integrations.

For a complete production schema using `makeKindRules`, `down`, supplied actor maps, hydration, and delegation helpers together, see [`packages/permissions/src/rebac/schema.ts`](https://github.com/inixiative/template/blob/main/packages/permissions/src/rebac/schema.ts) in [Template](https://github.com/inixiative/template).

## Performance

Run `bun run bench` in this repository to measure checks on your own shapes. On an Apple Silicon Mac (`bun 1.4.4`, `arm64`, `v1.4.0`, 2026-12-21), p50 per check:

| Case | p50 cost |
| --- | --- |
| `engineGlobals.with` overhead alone | 0.21 µs |
| Allowed `read` walk, 0 / 1 / 2 / 4 / 6 hops | 3.7 / 5.2 / 6.3 / 8.3 / 9.9 µs |
| Denied `read` walk, 0 / 1 / 2 / 4 / 6 hops | 4.9 / 9.2 / 14.6 / 22.5 / 32.0 µs |
| Denied 3-hop walk, 10 to 10,000 entitlements on other resources | 19.7 µs (flat) |
| Denied 3-hop walk, 10 to 10,000 entitlements on same resource (anchor missed) | 20.5 µs (flat) |
| Allowed 3-hop walk, 10 to 10,000 entitlements on same resource (match last) | 25.0 µs (flat) |
| `{ rule }` attribute check at 1 / 3 / 6 hops up | 4.4 / 4.2 / 4.1 µs |

Entitlement lookup builds a lazy per-holder anchor index on first entitlement check, keeping lookup time flat from 10 to 10,000 held entitlements.

**Footprint (`v1.4.0`):** 6,768 lines (260 KB) of production TypeScript across `index.ts` and `src/`; 20,831 lines (741 KB) across 53 test files (772 tests, 2,004 assertions); 1.0 MB total tracked source on GitHub.

## Documentation

- [How it compares (`COMPARISON.md`)](./COMPARISON.md): sourced feature comparison across 10 other authorization systems, codebase sizes, and scope boundaries.
- [Technical reference (`docs/REFERENCE.md`)](./docs/REFERENCE.md): complete specification covering vocabulary, `ActionRule`, supplied maps, null checks, cross-source bridges, `pseudoField`, `grantsBelow`, delegation helpers (`delegate`, `capAtRole`, `BuiltOwners`), tenant boundaries, the relation lens, every refusal code, and every export.
- [Verb catalog (`docs/VERBS.md`)](./docs/VERBS.md): one verb per public operation and internal invariant, enforced by `test/verbs.test.ts`.
- [Changelog (`CHANGELOG.md`)](./CHANGELOG.md): release history through `1.4.0`.

## Contributing

Contributions are welcome. Read the [contributing guide](https://github.com/inixiative/.github/blob/main/CONTRIBUTING.md) before you open a pull request. Aron Greenspan and the inixiative project own inixiative. You keep ownership of what you contribute and give them full rights to use it under the contributor agreement.

## License

MIT
