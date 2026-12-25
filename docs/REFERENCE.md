# @inixiative/permissions technical reference

> Full reference manual for [`@inixiative/permissions`](../README.md). Start with the [README](../README.md) for the guided overview, [COMPARISON.md](../COMPARISON.md) for the sourced system comparison, and [VERBS.md](./VERBS.md) for the verb catalog.

**Check access, query it in both directions, and trace the grants behind it.**
One TypeScript library answers four questions using the same rules over your own records.

| Question | Function | Result |
| --- | --- | --- |
| Can Alice read this document? | [`makeRebacCheck`](#the-check-engine) | A yes or no on the document. |
| Which documents can Alice read? | [`makeRebacAdmittedRecords`](#querying-what-can-i-read-makerebacadmittedrecords) | A condition you can compile into a Prisma or SQL filter for supported rules. |
| Who can read this document? | [`makeRebacAdmittedActors`](#querying-who-can-read-this-record-makerebacadmittedactors) | An `ActorRequirement` and candidate entitlements for your app to look up. |
| Which entitlements let Alice read it? | [`makeRebacPaths`](#every-path-makerebacpaths) | The chains of entitlement references behind each successful path. |

**Reflection works in both directions.** Start with Alice to filter a document list.
Start with the document to build its access list. For that second query, your app finds
actors who meet the requirement, then batch-loads distinct candidate holders. Check each
remaining holder on the original document with their own actor data before including them.
Include superadmins separately.

## Scope a document grant with an anchor

This [entitlement](#entitlements) lets Alice read documents the grantor can read in organization
`o1`. The **anchor** sets the scope. The action applies to each document.

```json
{
  "resource": "db:Document",
  "actions": { "read": true },
  "anchor": { "resource": "db:Organization", "id": "o1", "path": "space.organization" },
  "ref": "org-share"
}
```

The engine follows `space.organization` from the document to check that it reaches `o1`.
The grant gives Alice no access to the space or organization itself. To scope the grant
to one space, anchor at that space with `path: "space"`. For one document, anchor at
the document and omit `path`.

The engine checks each grantor's current authority at every link in a delegation chain.

## Rules as data

Combine role grants (RBAC), relationships (ReBAC), and conditions on records and actors
(ABAC) in one schema. For rule-based access control (RuBAC), write conditions as positive or [guarded](#guarded-exclusions)
[`@inixiative/json-rules`](https://github.com/inixiative/json-rules) expressions. You can store
schema rules, role grants, entitlements and row rules as JSON.

**A tenant can change a rule on one record without a deploy.** Use `makeRebacCheck` to authorize
the edit on the record, then validate the proposed rule with `validateActionRule` before saving it.
A row rule adds a way to get access. It cannot override an existing grant with a deny.

Checks run in your process over your own records. The optional hydrator batches related rows
through your `loadMany`. There is no second authorization store to keep in sync.

[Compare authorization systems](../COMPARISON.md) for a worked example and a sourced feature table. MIT licensed.

## Core and helpers

The code is split the same way you can use it:

- **`src/core`**: the algebra, `check`, the permix, entitlements, the grant check and validation. This is the library. It never imports a helper, and a test keeps it that way.
- **`src/helpers`**: optional building blocks on top of the core. **Delegation** (`delegate`, `capAtRole`, `applyPermissions`, `permixOf`, `wellFormedEntitlements`) resolves a token's or integration's permissions from its owner's. **Hydration** (`makeHydrator`) loads a record with the relations a check walks.

Want your own delegation model or your own loading? Skip the helpers and call `check` with a permix you set up and a record you loaded. Loading rows, mapping roles to grants, and naming actions and roles stay in your app (for example, [`@template/permissions`](https://github.com/inixiative/template) passes one schema map, its prisma map, polymorphism registry and rules, and its role mappings).

## Vocabulary

The nouns are below. The verbs, one per operation with the name that says the action, are in
[`docs/VERBS.md`](./VERBS.md); a test fails when an export is missing from it.

| Word | Means |
|---|---|
| **resource** | a model of one of your field maps, named `map:Model` with the model spelled as its field map spells it (`db:Organization`, `crm:Account`); a record is one row of it. Every model of a map in `fieldMaps` that is not supplied is a resource: nothing lists them, and a relation the app does not want loaded says so on the field (`/// @permissions(hydrate: false)`) |
| **action** | a verb on a resource, defined by the schema (`own`, `manage`, `operate`, `read`, or your own) |
| **schema map** | the one object every entry point takes: the field maps (`fieldMaps`), the `polymorphismRegistries`, the `bridges`, and the rules (`permissions`) |
| **schema** | the rules of the schema map (`permissions`): per resource, the rule (`ActionRule`) that decides each action: a grant, a relation walk, a condition, or a combination |
| **resource delegation** | a rule naming another action on the same resource (`manage: 'own'`, `read: 'operate'`); pure resource delegation is a bare name or top-level `any` (`resourceDelegationActions`) |
| **relation delegation** | a rule crossing a relation to another resource — a `{ rel, action }` hop, joined bridge, or declared `down` list arm (`relationDelegationResources`) |
| **grant** | an entry a role gives: actions on a resource or one record (`{ resource, id?, actions }`); the grants a permix holds are its table |
| **entitlement** | an entry given beyond a role: actions on a resource, from an anchor, with an optional `where`, backed by whoever granted it |
| **anchor** | the record an entitlement acts from, reached from the entitled record along `path` |
| **actor** | who is acting, given to a check as a supplied model's row (`actor:<Model>`) in `bridgeData` |
| **permissions** | what the actor acts from, as data: groups of entries, a group with an `owner` being entitlements backed by that owner (`Permissions`) |
| **owner** | the record a delegate acts for (a user, a membership, an organization, another delegate), whose permissions back its entitlements |
| **delegate** | a token or integration that acts from its owner's permissions: `full`, capped at a ceiling, entitlements, or a mix |
| **full** | the owner's permissions, whole and live |
| **ceiling** | the action a delegate's role maps to; the owner's grants are kept at it (`capAtRole`) |
| **supplied bridge** | a json-rules bridge with no join (no `on`): its far model's row is given to each check in its `bridgeData`, and rules on the models it starts from read it |
| **supplied model** | the far end of a supplied bridge (`actor:User`), read by rules as `<map>:<Model>.<column>` |
| **supplied map** | a field map a supplied bridge ends in (an app's `actor` map: who is acting), or one joined by key from a supplied map (`sec`, joined from `actor:User`) |
| **permix** | the installed form of a holder's permissions that `check` reads |
| **pseudo record** | the would-be row a create or a grant is checked on; the rows built for it below the anchor, with keys and parents but no ids, are **stand-ins** |
| **requirement** | the entitlement-free `ActorRequirement` tree returned by `makeRebacAdmittedActors` over non-superadmin `permix` grants and omitted supplied models |
| **entitlement candidate** | one `{ resource, record, actions, anchors }` entry returned by `makeRebacAdmittedActors` describing the entitlement rows that could admit the asked action at a visited record |

## Permission algebra (`ActionRule`)

```ts
type ActionRule =
  | string                       // rbac: delegate to another action on the same resource
  | { rel: string; action: string }  // rebac: walk a relation, then check `action` on the target
  | { rel: string; arrayOperator: 'any'; condition: ActionRule } // rebac across a list: some item passes
  | { rule: Condition }          // abac: a json-rules predicate over the record and its supplied rows (`actor:<Model>`)
  | { any: ActionRule[] }        // OR
  | { all: ActionRule[] }        // AND
  | boolean                      // terminal: `true` allows, `false` denies
  | null;                        // terminal deny, as is an action the schema does not name
```

A `SchemaMap` is `{ fieldMaps, polymorphismRegistries?, bridges?, permissions }`, one object, so the
data shape and the rules cannot be passed mismatched:

- `fieldMaps`: every field map, by map name (`{ db: prismaMap, actor: actorMap }`): the maps of the
  records the app loads and walks, and the supplied maps alike.
- `polymorphismRegistries`: by map name, each value one map's registry by model name, the axes of
  each false-polymorphic model (`PolymorphismRegistry`; see
  [Polymorphic rules](#polymorphic-rules-the-fan-out)).
- `bridges`: one list of json-rules bridges between models of different maps. A joined bridge is
  crossed by a `rel` (see [Bridges](#bridges-cross-source-rel-walks)); a supplied bridge, one with
  no join, says whose row each check is given (see
  [Supplied maps](#supplied-maps-data-the-call-gives-who-is-acting-for-one)).
- `permissions`: the schema, mapping a **resource** to `{ actions: { name → ActionRule } }`.

Nothing else marks a map as supplied: a map is supplied when a supplied bridge ends in it, or a
joined bridge joins it to a supplied map. A map that starts a supplied bridge or is named in
`permissions` holds records, and is never taken as supplied. Every model of a map that is not
supplied is a resource.

A resource is named `map:Model` everywhere: in `permissions` keys, `subject.resource`, grants,
anchors, entitlements, `bridgeData` keys and bridge endpoints. It is json-rules' endpoint key, the model
spelled as its field map spells it (`db:User`, `actor:User`), so there is no table renaming a
resource to its model. A name with no `map:` throws. A relation leads to the model of its own map:
`db:User` and `actor:User` are two models.

## Writing a schema

Action names are **yours**: the engine imposes no vocabulary. The `own`/`manage`/`read` chain below
is illustrative; use whatever your roles grant. The map holds the field maps, then the rules:

```ts
import { Operator } from '@inixiative/json-rules';
import type { SchemaMap } from '@inixiative/permissions';
// written by `bunx field-map generate` after `prisma generate`
import { prismaMap } from './generated/prismaMap.gen';

const schemaMap: SchemaMap = {
  fieldMaps: { db: prismaMap },
  permissions: {
    'db:Organization': {
      actions: {
        own: null, //         terminal: granted only via permix roles, entitlements, or row rules
        manage: 'own', //     delegation chain: own ⊇ manage ⊇ read
        read: 'manage',
      },
    },
    'db:Membership': {
      actions: {
        read: { any: [{ rel: 'user', action: 'read' }, { rel: 'organization', action: 'read' }] },
        leave: { rel: 'user', action: 'operate' }, // your own row: a walk to your own user entry
        manage: { rel: 'organization', action: 'manage' },
      },
    },
    'db:Document': {
      actions: {
        read: {
          any: [
            { rule: { field: 'isPublic', operator: Operator.equals, value: true } }, // abac guard
            { rel: 'organization', action: 'read' }, // rebac: walk the relation
          ],
        },
        manage: { rel: 'organization', action: 'manage' },
      },
    },
  },
};
```

`rel` accepts dot-paths for multi-hop walks: `{ rel: 'space.organization', action: 'own' }` chains
through `record.space.organization`, resolving each hop's model from the schema map.

Rules built from the data shape (the kind rules of a polymorphic model) need the map before it has
rules, so such a map is built in two steps; see [Polymorphic rules](#polymorphic-rules-the-fan-out).

Records may also carry a `permissionRules` JSON field (`action → ActionRule`): a per-record rule (a
condition, a relation walk or both), so one record can take a rule its model's schema doesn't. `check` merges a row
rule **additively** (OR) with the schema rule, so per-record overrides can widen but never revoke.
A non-object `permissionRules` value on a row (such as `null`, a primitive, or an array) is ignored.
When `permissionRules` is an object, `check` validates each consulted rule before merging it: one that lacks a required guard, that delegates back to
its own action (a cycle), or that reads outside the [relation lens](#what-a-rule-may-read-the-relation-lens),
makes the check throw: a stored rule that is refused is a fault to fix, not a rule to skip. Validate
a stored row rule with `validateActionRule(rule, { schemaMap, resource, action, rowRules })` before
persisting it, so the author hears about it then: that one call reports everything the check
refuses. `additionalRules` and `rowRuleShapes` must be plain JSON-like data (getters, symbols, sparse arrays, `Array` subclasses, non-finite numbers, custom prototypes, and circular references throw).

### More rules for a record: `additionalRules`

A row rule opens one record. An app may have other places a rule comes from: a tenant that opens
every record it owns, say. `AdditionalRules<R>` is a declarative map keyed by resource and action —
the same shape as `schemaMap.permissions[resource].actions` — passed per call on
`subject.additionalRules` (to scope to the tenants in play) or on `CheckOptions` for factory-wide
rules:

```ts
const check = makeRebacCheck(schemaMap);
check(
  permix,
  {
    resource: 'db:Document',
    record,
    bridgeData,
    additionalRules: {
      'db:Document': {
        read: { rule: { field: 'organization.id', operator: Operator.equals, value: orgId } },
      },
    },
  },
  'read',
);
```

`check`, `paths`, `canGrantEntitlement` (optional 4th argument), `admittedRecords`, and `admittedActors` all accept
the same declarative `AdditionalRules<R>` map, ORing each rule with the schema rule and the
record's own rule (additive only) and validating every rule identically to stored row rules.
Validate each rule with `validateActionRule` before the app saves it, giving the other rule sets
that reach the record so a cycle through them is caught:

```ts
validateActionRule(rule, {
  schemaMap,
  resource: 'db:Document',
  action: 'read',
  rowRules: document.permissionRules,
  additionalRules: [tenantRules['db:Document']!], // each an action-keyed rule set for this resource
});
// { ok, errors }: the shape and positivity, a delegation back to `read`, and every read outside the lens
```

### Querying "what can I read": `makeRebacAdmittedRecords`

To push an actor's authorization filter down into a database query instead of hydrating every row,
reflect the action into a `json-rules` `Condition` and hand it to `toPrisma` or `toWhereSql`:

```ts
const admittedRecords = makeRebacAdmittedRecords(schemaMap, {
  onInvalidStoredRule: ({ resource, action, source, error }) => {
    logger.warn({ resource, action, source, err: error }, 'Quarantined invalid stored rule');
  },
});
const condition = admittedRecords(
  permix,
  {
    resource: 'db:Contact',
    bridgeData,
    additionalRules, // optional guarded tenantPermissionRules
    rowRuleShapes: { 'db:Contact': distinctContactPermissionRules }, // optional; omit to fail closed
  },
  'read',
);
const plan = toPrisma(condition, { map: dbFieldMap, model: 'Contact' });
const where = await executePrismaPlan(plan, prisma);
```

The reflected condition is exact: on every hydrated record of `subject.resource`, `check(condition, record)`
matches `makeRebacCheck(schemaMap)(permix, { ...subject, record }, actionOrRule)`.

- **Per-row `permissionRules` (`rowRuleShapes`):** By default, reflecting a resource whose field map
  carries a `permissionRules` column fails closed (`ReflectionRefusal('row_permission_rules')`).
  When the caller supplies the distinct non-null `permissionRules` values present in that table via
  `subject.rowRuleShapes[resource]` (or `[]` when none exist), each distinct shape is reflected once
  and guarded by `{ field: 'permissionRules', operator: 'equals', value: shape }` — compiling
  through `toPrisma` (an optional DB Hash index on the JSONB column lets Postgres serve the
  guard directly; the library itself stays DB-free). Note: `toWhereSql` does not compile whole-Json
  object equality; use `toPrisma` for `rowRuleShapes`.
- **Quarantine (`onInvalidStoredRule`):** By default, a stored rule in `rowRuleShapes` or
  `additionalRules` that fails `validateActionRule` throws (matching `makeRebacCheck`). Passing
  `onInvalidStoredRule` quarantines that single invalid rule (treating it as `false`, fail-closed)
  and reports it at most once per reflection call so one stale rule never fails a global list query.
  Note that quarantine is intentionally more forgiving than `makeRebacCheck` (which throws on an
  invalid stored rule on that record), while valid-but-unreflectable rules (such as a recursive
  relation cycle) still throw `ReflectionRefusal` rather than silently under-admitting valid rows.
- **Knowing which stored rules to load (`relationDelegationResources`):** Before calling
  `admittedRecords(permix, { resource, additionalRules, rowRuleShapes }, actionOrRule)`, call
  `relationDelegationResources(schemaMap, resource, actionOrRule)` to get the set of `map:Model`
  resources reached by relation delegation (`{ rel, action }` hops, joined bridges, and declared
  `down` list arms — following resource delegations and both `any` and `all` arms) from
  `(resource, actionOrRule)`, itself included. It reads the static schema map only — if loaded
  `additionalRules` or `rowRuleShapes` themselves introduce `{ rel }` or list hops to resources not
  reached by `schemaMap.permissions`, walk those stored rules too (via
  `relationDelegationResources(schemaMap, targetResource, storedRule)`).
- **Fail-closed refusals:** When an exact static condition cannot be constructed, reflection throws
  `ReflectionRefusal` with a typed `code` (`ReflectionRefusalCode`) and `path`:
  - `opaque_permix`: the `PermixLike` was not created by `createPermissions`.
  - `callback_grant`: an installed grant uses a runtime callback function.
  - `row_permission_rules`: the resource carries a `permissionRules` column and no `rowRuleShapes` entry was supplied.
  - `cross_source_bridge`: a `{ rel, action }` hop crosses a joined bridge into another data source.
  - `cycle`: the action recurses across relation hops into itself (`admittedRecords`), or a hydrated data cycle yields infinitely many entitlement anchor paths (`admittedActors`).
  - `unsupported_condition`: a condition, binding, accessor property, non-invertible comparison against a symbolic path, `DateTime` flip asymmetry, or non-`String`/non-enum resource id type cannot be reflected statically.

### Querying "who can read this record": `makeRebacAdmittedActors`

Given one hydrated record, reflect the inverse question into an exact, entitlement-free
`ActorRequirement` (over non-superadmin `permix` grants and omitted supplied models) plus a flat
superset of `entitlementCandidates`:

```ts
const admittedActors = makeRebacAdmittedActors(schemaMap);
const { requirement, entitlementCandidates } = admittedActors(
  {
    resource: 'db:Contact',
    record,
    // Partial supplied bridgeData: give what is known (clock, actor kind); omit what stays symbolic.
    bridgeData: { 'actor:Clock': [{ now }], 'actor:Acting': [{ model: 'User' }] },
  },
  'read',
);

// Both queries belong to the app. Batch-load a permix for each distinct holder.
const matches = await usersMatchingRequirement(requirement);
const users = new Map(matches.map((user) => [user.id, user] as const));
const holders = await usersHoldingEntitlements(entitlementCandidates);
const check = makeRebacCheck(schemaMap);
for (const { user, permix } of holders) {
  if (!users.has(user.id) && check(permix, subjectFor(user, record), 'read')) {
    users.set(user.id, user);
  }
}
```

- **Reuse of the engine walk:** Runs `evaluate` with a requirement algebra and leaf hooks — relation
  hops, joined bridges, declared lists (`down`), per-row `permissionRules`, `additionalRules`,
  and loop guards behave identically to `makeRebacCheck`.
- **Grant scope (`id: string | null`):** `{ grant: { resource, action, id: 'o1' } }` matches either
  an id-keyed grant on `resource:o1` or a resource-wide grant on `resource`; `id: null` matches a
  resource-wide grant ONLY.
- **Partial supplied `bridgeData` & residual `{ rule }`:** Supplied models given in `bridgeData`
  fold concretely (a root supplied model with `[]` throws like `makeRebacCheck`; a joined supplied
  model with `[]` folds as absent). Omitted supplied models remain symbolic in `{ rule }`, whose
  paths are keyed by supplied model name (e.g. `{ 'actor:Acting': { model: 'User' }, 'actor:Token': { integrationId } }`)
  with exact-string defaults (`caseInsensitive: false`, `fuzzy: false`) already stamped on every
  leaf so `check(rule, actorRow)` evaluates identically without extra options. For pure-grant
  queries (such as notification recipients), pass `actor:Acting` (and `actor:Clock`) so actor-kind
  leaves fold away.
- **Root confirmation needs full `bridgeData`:** When confirming entitlement holders with
  `makeRebacCheck`, pass each holder's own full `bridgeData` (`subjectFor(user, record)`).
- **Superadmins excluded by design:** Add superadmins at the app layer when auditing who has access.
- **Fail-closed refusals:** Throws `ReflectionRefusal` when a `{ rule }` cannot be reflected over
  omitted supplied paths — only `equals` flips symmetrically (so date comparisons like `expiresAt`
  against an omitted `actor:Clock`, or flipped `equals` where a `DateTime` column holds a raw ISO
  string/number or a `Date` compares against a non-`DateTime` column without `coerceType`, refuse
  loudly) — or when a hydrated data cycle yields infinitely many entitlement anchor paths.

## Crossing a list: some item passes

A `{ rel, action }` walk is to-one and never crosses a list. A rule that turns on a row in a list
(you may chat when you are one of the conversation's participants) uses its own arm:

```ts
'db:Conversation': {
  actions: {
    isParticipant: {
      rel: 'participants', //   a declared list relation (or toOne.path.list)
      arrayOperator: 'any', //  the only operator
      condition: { //           an ActionRule, judged on each item as the item's own resource
        all: [
          {
            rule: {
              all: [
                { field: 'id', operator: 'exists' },
                { field: 'leftAt', operator: 'equals', value: null },
              ],
            },
          },
          { any: [
            { rel: 'member.shopper', action: 'operate' },
            { rel: 'member.staffUser', action: 'operate' },
          ] },
        ],
      },
    },
    chat: { all: ['create', 'isParticipant'] },
  },
},
'db:Message': { actions: { read: { rel: 'conversation', action: 'isParticipant' } } },
```

The arm passes when `condition` passes on some item. Inside `condition` a string is an action on
the item's resource, `rel` walks from the item, and `{ rule }` reads the item, so the item's model
is a resource in the map (it needs no actions of its own). A record below the list can delegate to
its parent (`db:Message.read`), or walk a followed to-one prefix directly into the list
(`rel: 'artifact.artifactEffectivePermissions'`).

**When to reach for it.** Whenever access to a record turns on one of its child rows, and the
record holds no key to walk up:

- *Membership*: you are one of the conversation's participants (above).
- *A junction table*: a resource is attached to many projects, and whoever can read one of those
  projects reads the resource. The role or entitlement stays on the project; the resource's rule
  goes down to the junction rows and up from each to its project.

  ```prisma
  model IntegrationResource {
    /// @permissions(down: [project.organization])
    projects ProjectIntegrationResource[]
  }
  ```

  ```ts
  'db:IntegrationResource': {
    actions: {
      read: { rel: 'projects', arrayOperator: 'any', condition: { rel: 'project', action: 'read' } },
    },
  },
  ```

  `db:Project.read` walks on to the organization here, so the declared path is `project.organization`.

When the record holds the key itself (a message's `conversationId`), use a plain `rel`; this arm
is only for the direction a to-one walk cannot go.

The shape is json-rules' array condition, `{ field, arrayOperator, condition }`, with `field`
renamed `rel` because the list is a relation walked through the table. The third key is
`condition` and not `rule`: in this language `rule` always holds a json-rules condition, and one
key with two meanings is what `validateActionRule` would have to guess at.

**The list is declared in the Prisma schema**, on the list field, and the map carries it:

```prisma
model Conversation {
  /// @permissions(down: [member.shopper.user, member.staffUser.user])
  participants ConversationParticipant[]
}
```

`down` is a flat list of dotted paths from an item. Each names a leaf by its full path, and
everything above a leaf loads with it; `down: []` loads the items and nothing under them. Each
segment is a to-one relation that owns its foreign key and leads to a resource in the map. The
item model has exactly one foreign key back to the parent (an implicit many-to-many has none and
is refused), and a path may not start back up that key. A list that is not declared is never
crossed.

- **What loads, and what doesn't.** A declared list is part of its parent's row: `loadMany` is asked
  for the parents with their `down`, and returns each row holding every item, each item holding the
  row on every declared path (in a Prisma app, one `findMany` with the include
  `prismaIncludeOfDown` gives). Wherever that row is reached, as the record you pass or as a parent of it,
  it carries the same list. The hydrator reads nothing more under an item and keeps of each item
  only its columns and the declared paths: none of its other parents, no second list, nothing
  above the rows on a declared path. That is what "one jump down" means, and it is why loading
  never backtracks into the record it came from.
- **One jump in the engine too.** An item's view holds no list, so a list arm met under an item
  finds nothing whatever the record holds, and a bridge hop under an item denies.
- **To-one prefixes before a declared list.** A list arm's `rel` may walk followed to-one
  relations before the declared list (`{ rel: 'artifact.artifactEffectivePermissions', arrayOperator:
  'any', condition }`), because hydration already loads declared lists onto every followed parent.
  Dotted list prefixes work across every rail (`check`, `paths`, `admittedRecords`, and
  `admittedActors`).
- **A column an item does not carry fails.** A rule over a column the item came back without (a
  `select`, a projection) never passes: a rule names the value that is there
  (`status equals 'active'`), with `exists` beside any comparison with a path, and a null check
  needs the item's key to exist beside it (`all: [id exists, leftAt equals null]`).
- **Why only `any`.** Every other array operator (`all`, `none`, `atMost`, `exactly`, `empty`,
  `notEmpty`, `atLeast`) holds on a list with no rows or counts rows, so it would pass on a record
  whose list was never loaded, or pass for nobody in particular. They are refused by name (code
  `arrayOperator`). A `condition` that never walks into the table (`true`, or a bare `{ rule }` on
  the item) is "the list is not empty" under another spelling; write conditions that reach a
  person.
- **A list never passes on a stand-in.** The pseudo record a grant is checked on has no lists:
  `pseudoRecordsBelowAnchor` builds keys and parents, never items, and a `where` cannot set one (only scalar
  values are copied, see [Granting one](#granting-one)). So nobody grants "participant of every
  conversation in the store"; a grant that rests on the list is anchored where a real list is (the
  conversation itself, or a record below it).
- **Entitlements under an item** work as anywhere: one held on a membership row makes its holder
  count where that member is a participant, because a delegate of the participant is the
  participant wherever a rule walks to them. Whoever granted it is judged on the same item, so it
  stops when the member leaves. In the grant check's first pass nothing met under an item counts
  (`grantsBelow` is about rows above the granted record, and an item is not one), so the outcome
  never turns on whether a loader hands the same object to an item and to a parent.
- **`paths`** reports one admission per admitting item, merged when equal, and the list arm is
  never pure resource delegation: `resourceDelegationActions` and `capAtRole` do not pass through it.

**Declare what the rule walks.** `validateSchemaMap` and the run time agree on what a declaration
must carry: every relation a rule walks or reads under an item, followed through the actions the
walk lands on, is inside a declared path. A check refuses a schema that breaks this on first use,
the way it refuses a negated rule, so it cannot go unnoticed in an app that never runs
`validateSchemaMap`. In the example `operate` on a membership is `{ rel: 'user', action: 'operate' }`,
so the leaves are `member.shopper.user` and `member.staffUser.user`: three segments.

Why the stricter reading. With only `member.shopper` declared, the walk still passes for a person
whose table holds an id-keyed grant of `operate` on their own membership row, because the table
answers before the rule is walked. It denies for a person whose `operate` comes through the rule
(`db:User.own`), and for a grantor judged the same way, although the same action on the same row
passes when the row is hydrated from above. One action answering two ways by how its row was
reached is the under-hydration the hydrator exists to remove, and the library cannot see tables
from a schema. So the declaration follows the rule. To load less, say less in the rule: an action
the table alone answers (`self: null`, granted by id on the membership row) needs only
`member.shopper`, and validates with two segments.

Rules outside the schema are judged against the declaration too: see
[where the lens runs](#what-a-rule-may-read-the-relation-lens).

## The check engine

```ts
import { engineGlobals } from '@inixiative/globals';
import { makeRebacCheck, type SchemaMap } from '@inixiative/permissions';

// The field a record's grants are keyed by: `id` unless set (`uuid`, `_id`, `ID`…). Set it once at
// boot, before creating schema maps, holders or checks, and do not change it afterward: checks read
// the current field, while annotations and installed entitlements may keep earlier validation results.
engineGlobals.set('permissions.idField', 'uuid');

// the one schemaMap the walk reads: the models' relations and foreign keys (an @inixiative/field-map
// FieldMap, as `field-map generate` writes it), the polymorphic models' kinds, and the rules
const schemaMap: SchemaMap = { fieldMaps: { db: prismaMap }, polymorphismRegistries: { db: polymorphismRegistry }, permissions };
const check = makeRebacCheck(schemaMap);

check(permix, { resource: 'db:Membership', record }, 'manage');
// string → permix grant or schema delegation; { rel } walks `record.organization` (or a bridge,
// see below); { rule } evals json-rules over the record and its supplied rows (actor:<Model>); any/all compose. A data loop denies; a rule naming itself throws.
```

The first check judges the map whole and freezes `permissions` and `bridges`, so the answer it
gave holds for every later check; the field maps are the app's and are not frozen. If a caller
replaces `schemaMap.permissions` with a new object after first use, checks built earlier follow the
replacement and judge it on its next call; inline `ActionRule` objects passed directly to a check
are judged and frozen once per resource.

**String-only record IDs.** Grants keyed by id match only non-empty string values on
`permissions.idField` (`recordId`, colon-safe because permix keys are `resource:id`). Numeric
primary keys never match id-keyed grants (only resource-wide grants match them), and
`makeRebacAdmittedRecords` refuses resources whose `idField` is neither `String` nor an enum with
`unsupported_condition`.

**Exact strings everywhere.** Every check, grant check, and reflected condition forces
`jsonRules.string.caseInsensitive = false` and `jsonRules.string.fuzzy = false` regardless of
application globals, so read time, grant time, and database reflection always agree.

**There is no `self` arm. Identity lives in the table.** The actor's table holds grants on its own
user row like any other, so acting on your own row is `{ rel: 'user', action }`: the walk reaches the hydrated
`record.user` and checks `action` there, through the delegation chain and custom user actions alike.
A person, or a `full` delegate of one, holds `own` on its user; a narrowed delegate (a token holding only `read` on its
user) fails a write arm on its own row; a row without its `user` loaded is denied, never guessed
from the foreign key. `validateActionRule` rejects `self`.

The check takes a **subject**, `{ resource, record, bridgeData? }`, rather than a bare record; `bridgeData` is the
supplemental rows that back cross-source bridge hops and the supplied rows (below). A
`subject.resource` with no `map:` throws. `makeRebacCheck` is generic over the resource key
(default `string`). Pass your resource union and the map's `permissions` keys and
`subject.resource` both enforce it, so your own types need no casts:

```ts
type Resource = 'db:Organization' | 'db:Membership' | 'db:Document';
const check = makeRebacCheck<Resource>(schemaMap); // map: SchemaMap<Resource>
// now `schemaMap.permissions` is keyed by Resource, and `subject.resource: Resource`: a typo is a compile error.
```

Cycle detection knows a row by its key (`identityKeyOfRow`: the engine id field, else the model's
id columns, with its resource), else by the object, so an id-less record never produces a false
"cycle", and a true self/mutual delegation
(`read: 'read'`) throws instead of overflowing the stack. A loop made by data (a relation
walked back to a row already on the walk, as a linked hydration cycle can be) denies instead. The key includes the table being
walked (`(permix, resource, rowId)`), so an entitlement's owner revisiting the same node is not a cycle. A loop built from grant
data (two holders owning each other's entitlements) is not a schema bug and does not throw: the
back edge contributes nothing, and only a chain that reaches a real grant allows.
Answers for nodes reached across hops are memoized within a single check call whenever no test
during that sub-walk hit an active-path cycle, and a memoized answer is ignored whenever any node
in its footprint sits on the current active path; nothing outlives the check.

### Every path: `makeRebacPaths`

`check` answers whether anything admits and stops at the first thing that does. To know which
entitlements admitted, for routing a use, charging it or explaining it, run the same walk without
stopping:

```ts
const paths = makeRebacPaths(schemaMap, { limit: 20 });
paths(permix, { resource: 'db:Space', record: space }, 'read');
// [[['d-from-b', 'b']], [['d-from-c', 'c']]]
```

Each entry of the result is one way the check is admitted: the chains of entitlement `ref`s it
stands on, holder first. A grant held directly is `[[]]` and nothing admitting is `[]`. An `all`
that needs two delegated branches is one admission with two chains. Give an entitlement a `ref`
(the app's id for its row) to see it in a chain; one without a `ref` is `null` in its chain, so a
delegated link never reads as a grant held directly. Two rows alike but for their `ref` are both
reported.

- **One way in is reported once**, however many walks reach it (an entitlement holding `read`
  and `own` where `read` delegates to `own` is one admission).
- **The order is deterministic.** It is the walk's order: the schema before entitlements, and
  entitlements in the order they were set up. Sort by what your routing needs (for example, by row age).
- **`paths` is non-empty exactly when `check` is true.** They share one walk. `paths` keeps
  walking past an admission, so a loop it reaches that `check` never did adds nothing instead of
  throwing; a schema loop still throws in `check`.
- **The limit bounds the result, not the walk.** More than `limit` admissions (default 20) throws
  `PathLimitError`; stacked diamonds double the count at each layer. A walk that finds few
  admissions costs what a denying `check` costs today.

## Supplied maps: data the call gives (who is acting, for one)

The library has no notion of an actor. An app says whose rows each check is given by declaring
**supplied bridges** in `bridges`: json-rules bridges with no join (no `on`). The far model of a
supplied bridge is a **supplied model**; each check is given its row in `bridgeData`, keyed
`<map>:<Model>` as the joined bridges' far rows are. A `{ rule }` reads it as
`<map>:<Model>.<column>`, and on along its relations and to-one bridges
(`actor:User.org.plan`, `actor:User.sec:Posture.managed`). An app with no supplied bridges reads
none; an app with several reads them all alike.

The first endpoint says which rules read the row. `{ fieldMap: 'db' }` (json-rules 4.7) names only
a map: every model of `db`. `{ fieldMap: 'db', model: 'Document' }` names one model. The second
endpoint is the supplied model:

```ts
// the app's own actor map: which kind is acting, and each kind's own columns
const actor: FieldMap = {
  models: {
    Acting: { fields: { model: { kind: 'enum', type: 'ActingKind' } } },
    User: { fields: { id: { kind: 'scalar', type: 'String' } } },
    Token: { fields: { id: { kind: 'scalar', type: 'String' } } },
  },
  enums: { ActingKind: ['User', 'Token', 'Internal'] },
};
// a security tool's devices, joined to the actor by its id
const sec: FieldMap = { models: { Device: { fields: { userId: str, risk: str } } } };
const schemaMap: SchemaMap = {
  fieldMaps: { db: prismaMap, actor, sec },
  polymorphismRegistries: { db: polymorphismRegistry },
  bridges: [
    // supplied: every model of `db` reads the row of `actor:Acting`, `actor:User` and `actor:Token`
    ...['Acting', 'User', 'Token'].map((model) => ({
      endpoints: [{ fieldMap: 'db' }, { fieldMap: 'actor', model }],
      cardinality: 'oneToOne',
    })),
    // joined, from a supplied model: `sec` is a supplied map, its rows found by key
    {
      endpoints: [{ fieldMap: 'actor', model: 'User', on: 'id' }, { fieldMap: 'sec', model: 'Device', on: 'userId' }],
      cardinality: 'oneToMany',
    },
  ],
  permissions,
};

check(permix, {
  resource: 'db:Document',
  record: document,
  bridgeData: { 'actor:Acting': [{ model: 'User' }], 'actor:User': [user], 'sec:Device': devices },
}, 'read');
```

A **supplied map** is a field map a supplied bridge ends in (`actor`), or one joined by key from a
supplied map (`sec`, joined from `actor:User`). A map that starts a supplied bridge or is named in
`permissions` holds records, and is never taken as supplied. `validateSchemaMap` reports each of
these, and a check throws the first:

- **A rule reads a supplied model only if a supplied bridge starts from its model or its map.** A
  rule on `crm:Account` that reads `actor:User.id` is a read outside the lens until a second
  supplied bridge, `[{ fieldMap: 'crm' }, { fieldMap: 'actor', model: 'User' }]`, is declared. A
  bridge from `db:Document` alone gives the row to `db:Document`, not to `db:Organization`.
- **A supplied bridge does not end in a map of records**: "a bridge between `every model of db` and
  `actor:User` has no join, so its far end is supplied, but `actor` holds records (it has rules, or
  starts a supplied bridge): no chain leads from a supplied row into the records".
- **A supplied map is not joined to a map of records**: "a bridge between `actor:User` and `db:Doc`
  has one end supplied: no chain leads from a supplied row into the records".
- **A supplied bridge ends in a declared field map**: "… ends in the map `nope`, which is not in
  `fieldMaps`".

What the check does with a supplied row:

- **The call gives one row of each supplied model; the rest are found by key.** The far end of a
  joined bridge from a supplied model (`sec:Device`) is not given one row: `bridgeData` holds its
  rows, and the bridge finds them by key.
- **It is read at the row the rule is on.** A `{ rule }` reads it from the record it is checked
  on, never under a relation (`org.actor:User.id` is refused), and a `where` never reads it.
- **The engine fills it; a record never brings its own.** Before each `{ rule }` the check runs
  json-rules' `recordWithBridgeData`, with the joined rows indexed once per check: any key a row
  carries naming a supplied model is dropped, and the rows from `bridgeData` are put on. A row not
  given is absent, and a rule reading it fails.
- **A supplied bridge is never crossed by a `{ rel, action }` walk** (`{ rel: 'actor:User', action }`
  is refused). The library makes no bridge of its own from a resource to a supplied model: only the
  supplied bridges declared give a rule a row.
- **A list on a supplied row is crossed with the list arm**: `{ rel: 'actor:User.sec:Device',
  arrayOperator: 'any', condition }`, its own list relations too (`actor:User.groups`). An item is a
  supplied row with no actions, so its condition holds `{ rule }`s in `any` and `all`, read in the
  item's own lens.
- **A match needs `exists` on its field**, since two missing values match:
  `ruleFieldEqualsPath('ownerId', 'actor:User.id')` is `all: [ownerId exists, ownerId equals
  actor:User.id]`. A comparison with a literal needs none (`ruleFieldEqualsValue`).
- **Typed.** A model a supplied map lacks, a read off the end of its relations and bridges, a model
  reached twice on one chain and an enum value outside its enum are refused.
- **Stored rules too.** A row's `permissionRules` or an `additionalRules` entry that lacks a required guard,
  loops or reads outside the lens throws, as the schema's would.

## A null check: the row is there, and the column is empty

A null check also holds where the value is missing: a record that came back without the column, a
relation that is not loaded, a supplied row the call did not give. So `equals null` (and `in` with
null) is accepted only beside an `exists` on the key of the row it reads, in the same `{ rule }`;
a bare one is refused.
The key is the engine's id field (`permissions.idField`).

```ts
// a token with no role
{ rule: { all: [{ field: 'id', operator: 'exists' }, { field: 'role', operator: 'equals', value: null }] } }
// through a relation: the organization is loaded, and not deleted
{ rule: { all: [{ field: 'org.id', operator: 'exists' }, { field: 'org.deletedAt', operator: 'equals', value: null }] } }
// on a supplied row: a token is acting, and it has no parent
{ rule: { all: [{ field: 'actor:Token.id', operator: 'exists' }, { field: 'actor:Token.parentId', operator: 'equals', value: null }] } }
```

The same gate judges the schema's rules, a row's `permissionRules`, `additionalRules` and an
entitlement's `where`. Another column of the row does not stand in for its key: a grant's stand-in
record carries foreign keys and never its own key (`pseudoRecordsOfEntitlement` leaves it off, whatever the
`where` requires and even where a foreign key is the key), so a rule resting on an empty column cannot
be granted over many records. Give the column an explicit value when that grant is needed.

What the key proves is that the row is there, not that it came back whole. A check reads a
hydrated record, which carries every column and every to-one relation its lens shows; a caller that
hands in a row without a column, or names a to-one relation where its foreign key is meant
(`organization equals null` on a record whose organization was not loaded), still reads that as
null. Check the foreign key (`organizationId`), and never a key inside a JSON column, which has no
row of its own.

## Polymorphic rules: the fan-out

The standard shape of a polymorphic check: fan out over the kinds, each branch
checking its own kind first, every rule positive, every match checking its field exists. A kind with no row
(`default`, `Internal`) is named by its kind alone. `makeKindRules({ fieldMaps, polymorphismRegistries, bridges })`
builds them, reading the kinds from those three tables: a resource's polymorphic axis
(`polymorphismRegistries`, by map name then model), or a supplied model's enum field
(`'actor:Acting'`, `'model'`), a supplied model being the far end of a supplied bridge in `bridges`.
A kind the tables do not have throws when the rule is built.

The builders read the data shape, so they take the tables before there are rules (a whole schema
map is fine to pass); the rules they return then go into `permissions`:

```ts
import { makeKindRules, ruleFieldEqualsPath, type SchemaMap } from '@inixiative/permissions';

const shape = {
  fieldMaps: { db: prismaMap, actor },
  polymorphismRegistries: { db: polymorphismRegistry }, // your false-polymorphism registry, by model name
  bridges: actorBridges, // the supplied bridges to `actor:Acting`, `actor:User`, `actor:Token`
} satisfies Omit<SchemaMap, 'permissions'>;
const kind = makeKindRules(shape);

// one branch per kind of a side, each checking its own kind first; a kind left out denies
kind.ruleForEachKind('db:Token', 'ownerModel', {
  Organization: { rel: 'organization', action: 'manage' },
  User: ruleFieldEqualsPath('userId', 'actor:User.id'),
  default: true, // a kind with no row: its kind check is the whole branch
});
// the same action through each kind's own relation (the registry's foreign key)
kind.ruleActionThroughEachKind('db:Token', 'ownerModel', 'manage');
// kind membership, on a resource's side and on a supplied model
kind.ruleKindIsOneOf('db:Token', 'ownerModel', ['Organization', 'Space']);
kind.ruleKindIsOneOf('actor:Acting', 'model', ['Token', 'User']);
// a fan-out over who is acting
kind.ruleForEachKind('actor:Acting', 'model', { Internal: true, User: ruleFieldEqualsPath('ownerId', 'actor:User.id') });

const schemaMap: SchemaMap = {
  ...shape,
  permissions: {
    'db:Token': { actions: { manage: kind.ruleActionThroughEachKind('db:Token', 'ownerModel', 'manage') } },
  },
};
```

A resource's side takes an optional path prefix (`'integration.'`) for a side on a related row.
They return ordinary `ActionRule`s: validation, the walk and the builder see plain rules. The walk
infers no kind check on a `{ rel }` hop; under the full owner chain a Space-owned row also carries
its organization, and only an explicit branch says which kinds may walk it.

## Bridges (cross-source `rel` walks)

A `rel` can cross a **bridge**: a cross-source edge between two field maps (see
[`@inixiative/json-rules`](https://github.com/inixiative/json-rules)). The map holds one list of
bridges, and each is classified by its join and its ends:

- **No join:** a supplied bridge. Its far model's row is given to each check in `bridgeData` and
  read by a `{ rule }`; it is never crossed by a `rel`
  (see [Supplied maps](#supplied-maps-data-the-call-gives-who-is-acting-for-one)).
- **Joined, neither end supplied:** crossed by a `rel` from a record. Each endpoint names its key
  with `on`.
- **Joined, both ends supplied:** read by a `{ rule }` from a supplied row, its far rows found by key.
- **Joined, one end supplied:** refused on first use and by `validateSchemaMap` ("has one end
  supplied"), so no chain leads from a supplied row into the records.

Both ends of a crossed bridge are resources, named `map:Model`:

```ts
const schemaMap: SchemaMap = {
  fieldMaps: { db: prismaMap },
  bridges: [{
    endpoints: [
      { fieldMap: 'crm', model: 'Account', on: 'id' },
      { fieldMap: 'db',  model: 'User',    on: 'accountId' },
    ],
    cardinality: 'oneToMany',
  }],
  permissions: {
    'db:User':     { actions: { read: { rel: 'crm:Account', action: 'own' } } },
    'crm:Account': { actions: { own: null } },
  },
};
```

Bridges **don't hydrate** (they aren't FK relations). The join key is a scalar on the record
(`User.accountId`); pass the far rows as `subject.bridgeData` (keyed `map:Model`, the `indexBridges`
shape) and the engine builds the lookup itself. A resource whose map is not in `fieldMaps` is allowed in
`permissions` only as the far end of such a bridge, and nothing its rules read is checked. A far
row absent from `subject.bridgeData` denies the walk, whatever the far action is, an rbac grant on the far id included:

```ts
check(permix, {
  resource: 'db:User',
  record: { id: 'u1', accountId: 'acc1' },
  bridgeData: { 'crm:Account': [{ id: 'acc1', tier: 'gold' }] },
}, 'read');
```

## The permix wrapper

```ts
import { createPermissions } from '@inixiative/permissions';

const permix = createPermissions<'read' | 'manage' | 'own'>();
await permix.setup([{ resource: 'db:Organization', id: 'o1', actions: { own: true } }]);
permix.check('db:Organization', 'own', 'o1'); // true
```

Holds the holder's role-derived grants (keyed by `resource` / `resource:id`), its entitlements and a
superadmin bypass; who is acting comes in the check's `bridgeData`. App code populates it from roles and entitlements (hydration
stays app-side); the check engine reads it back through the `PermixLike` slice.

### Entitlements

A grant says what a role holds. An entitlement says what a holder (a token, a membership, an
integration) was given beyond its role: **an action, on a resource, from an anchor, with an
optional `where`**. It is installed with the permissions of whoever granted it, bound once per `setup`
call because the grantor is on the holder's row, never in the entitlement:

```ts
const o1 = createPermissions();
await o1.setup({ resource: 'db:Organization', id: 'o1', actions: { own: true } });

await permix.setup(
  [
    // manage space s1 (and what is under it)
    { resource: 'db:Space', anchor: { resource: 'db:Space', id: 's1' }, actions: { manage: true } },
    // manage the slack integrations of s1
    {
      resource: 'db:Integration',
      anchor: { resource: 'db:Space', id: 's1', path: 'space' },
      where: { field: 'provider', operator: Operator.equals, value: 'slack' },
      actions: { manage: true },
    },
  ],
  { owner: o1 },
);
```

Entitlements never enter the table. The engine consults them at a node only after the table and
the schema rule both miss, with the record in hand. An entitlement answers an action when it holds
that action or one that implies it by pure resource delegation (`resourceDelegationActions`): `manage` answers `read`
where `read` delegates up to `manage`. One applies when all three hold:

- **Its `anchor` is reached along its `path`.** `anchor.path` names the relations from the
  record up to the anchor (`'space.organization'`); the hydrated record at the end of the path is
  the anchor (its resource and id). Only the anchor's id is fixed: a record that moves inside the
  anchor stays reached, one that moves out stops. The path picks the side when a record hangs from
  two parents of one model (`targetOrganization`, not `sourceOrganization`), so a relation the path
  does not name never counts, and a path through a list relation reaches nothing. A record anchored
  at itself has no path. The action is checked on the record, never asked of the anchor.
  **A polymorphic step admits every kind that carries its keys.** A polymorphic record carries the
  ids of everything above it, so `organization` on an integration admits each kind whose registry
  columns (`schemaMap.polymorphismRegistries`) hold `organizationId`: the organization's own, a space's, a
  member's, a space member's. The step passes when the record is one of those kinds; the `where`
  narrows them (`ownerModel equals Organization` is the organization's own; `ownerModel in [...]` keeps the kinds it names). A side is a
  different axis, so `targetOrganization` reaches what an organization received and never what it
  sent.
- **`where` holds.** The `where` is plain json-rules over the record at that node, `field` and `path` both
  starting there and free to climb hydrated parents (`space.organizationId`). Whatever referred to
  the holder (its own id, its user) is written in as a literal when the grant is made.
  Positive conditions support `equals null` beside `exists` on the row key. A plain outer `all`
  can also contain `notEquals` with one string, finite number or boolean, or `notIn` with a
  nonempty list of those literals. Each exclusion needs a plain `exists` on the exact same
  local column in that `all`. A single guard covers multiple exclusions on its field. Missing
  and null values fail. Nested exclusions, field comparisons in exclusions, extra operator
  options (except the `coerceType` an editor stamps) and other negative operators are refused.
  `where: false` always fails. Setup refuses `where: null`.
  Validate the shape with `entitlementProblem(entry)`. At grant and read time the lens also
  checks that the literal fits a single mapped String, Boolean, Int, Float or enum field.
  These types compare directly to JSON primitives. For example, Decimal columns can have
  multiple string representations of the same number. Supply records of the declared types. Exclusions admit new values, so use `in` for a closed
  set of allowed states. A separate grant can still admit the record.
- **The grantor is still in control.** The owner's permissions, walked from this very record through
  the normal schema, allow the action being asked, not the one held: a `manage` entitlement
  whose grantor is down to `read` still answers `read`, and every owner up a chain is asked the
  same action. That is the only tenancy check and it is live: a space
  moved to another org stops reaching the grantor on the next request, no fetch. The record's
  schema guards run inside that walk, and a `{ rule }` met there still sees the
  request's actor as `actor:<Model>`. A holder can never exceed its owner on the same record and action; owners nest
  (token ← membership ← org) because an owner's permissions carry its own entitlements.

`setup` refuses an entitlement without an `owner`, a `where` without a `anchor`, an `anchor` on
another resource without a `path` or on its own resource with one, an `id` beside a
`anchor` (a single row is `where: { field: 'id', … }`), a non-boolean action, `where: null`, an
invalid `where`, or a `grantsBelow` that is not `true` or sits beside a `where`, before touching any state; `entitlementProblem(entry)` names the
problem (or returns `null`), so stored entries can be filtered before they are installed. An entitlement the holder already holds from the same owner (identical, or the same with fewer actions) is a no-op; two alike but for their `ref` or their `grantsBelow` are two rows; `coversEntitlement(held, entry)` and `withoutRedundantEntitlements(entries)` apply the same rule to a list before it is stored. `replace: true` clears entitlements with the table. `getJSON`
carries grants only. Tenancy is as live as the owner's grants are id-keyed: an owner's permissions with a
resource-wide grant, or the superadmin flag, short-circuits before any walk.

#### Granting one

A grant is an action, and grant time mirrors read time through the same check. Build the grant
check with the same map as the rebac check, build the entry's pseudo records from the hydrated
anchor, and ask of each:

```ts
const canGrantEntitlement = makeCanGrantEntitlement(schemaMap);

const entry = {
  resource: 'db:Integration',
  anchor: { resource: 'db:Space', id: 's1', path: 'space' },
  where: { field: 'provider', operator: 'equals', value: 'slack' },
  actions: { manage: true },
};
const pseudoRecords = pseudoRecordsOfEntitlement(schemaMap, entry, await hydrate('db:Space', space)); // null: malformed
pseudoRecords?.every((record) => canGrantEntitlement(writer, entry, record)); // every Slack integration of s1?
```

**Passing on a held entitlement narrowed.** A delegated grant keeps every condition of the held
`where` and may add conditions beside them, never rewriting one: a narrower list is
`all[ id in [A], id in [A, B] ]`, the held `in` kept whole. `delegatedWhere(held, ...added)` builds
it: `all` of the added conditions, then the held `where`'s conjuncts, flat (a held `all` is spread,
never nested; one conjunct comes back alone). The grant check reads a narrowing as "every held
conjunct is among the entry's", in any order; build it with `delegatedWhere`:

```ts
delegatedWhere(slack, general); // { all: [general, slack] }
delegatedWhere({ all: [slack, team] }, general); // { all: [general, slack, team] }
```

#### Guarded exclusions

A schema action, a row’s `permissionRules` and an `additionalRules` entry can use the same
guarded exclusions as an entitlement’s `where`. Here the application fixes the organization
and requires the actor to read it. Only the last condition comes from the tenant.

```ts
const read = {
  all: [
    { rule: { field: 'organization.id', operator: 'equals', value: 'A' } },
    { rel: 'organization', action: 'read' },
    { rule: { all: [
      { field: 'label', operator: 'exists' },
      { field: 'label', operator: 'notIn', value: ['payroll', 'legal'] },
    ] } },
  ],
}
```

A reader of both A and B still fails this branch on B’s records. A missing or null label
fails even on A’s records. `exists` alone establishes neither tenant ownership nor who can
read the row. Applications must supply those checks from trusted data. Keep them outside
tenant-controlled alternatives. Each rule adds an independent way to grant access, so a
different grant can still admit payroll.

Put each literal exclusion and its plain `exists` together in the outer `all` of **one**
JSON condition. A guard in another action branch does not count. Only a mapped local
String, Boolean, Int, Float or enum column with matching literals qualifies. Actor fields,
relation paths, list items, field comparisons, nested exclusions and other negations are
refused. Prefer `in` when new values should be private by default.

Run `validateSchemaMap` before use. The first check validates the whole schema even for
a superadmin. Checks also validate consulted row and additional rules. A malformed rule
throws. A non-object `permissionRules` field on a row is ignored.

`pseudoRecordsOfEntitlement` first refuses a malformed entry (null), by the rules `setup` applies
at install, so validity and the grant are one check before saving. It then builds the pseudo
records of `entry.resource` from the anchor down the path
(`pseudoRecordsBelowAnchor(schemaMap, resource, path, anchorResource, anchor, where?)`, also exported for
a record you are about to create, narrowed by its `where` the same way). The writer must pass on
every pseudo record it returns.

What a pseudo record holds:

- **Keys and parents from the path.** At each step: the foreign keys whose values the parent
  knows, and the parent attached under the relation. Ids below the anchor are unknown.
- **One record per polymorphic kind.** A polymorphic step gives one record for each kind whose
  foreign keys the step uses, each with its owner row built from the rows above the anchor, along
  every relation that leads there.
- **Only positive conditions can remove kinds.** Exclusions never reduce the set the writer must cover. The `where`'s positive root leaves (the `where` itself, or each
  leaf of its top `all`; nothing nested) on the first step's kind field with a literal `value` are
  checked on each record's kind, and a kind a leaf fails is dropped (`ownerModel in [Organization,
  Space]` keeps those two). No other leaf drops a record: dropping one loosens the grant, so only
  the kind, which every real record of that kind shares, may do it.
- **The values the `where` requires on the record's own columns.** Each root leaf that is an exact
  `equals` (`equals null` gives `null`) is copied onto the record: scalar values only, on fields
  that are not relations or lists, so a `where` never puts a row or a list on a pseudo record. A
  field two root leaves require with different values is left unknown, since no record holds both
  and the order of conjuncts must not decide a grant. An `equals` on a Json column or a scalar
  list is refused at grant time; write such a condition on a scalar field.
- **Never its own key.** A pseudo record is not a row that is there, so a rule that asks its key
  to exist (a null check, above) fails on it.
- **The path wins.** A foreign key the path knows overrides the same key required by the `where`,
  so a `where` cannot move the record out from under its anchor. A foreign key the path leaves
  unknown keeps the value the `where` requires, and the rules still walk the relation.

Below the record itself, a stand-in takes a value from the `where` only on a pseudo field (next).
The result is `null` when no kind is left, the anchor row is not the entry's, or the path does not
end at the anchor's model through to-one relations. A self anchor is the anchor row itself.

**Pseudo fields: fields a `where` may set on a stand-in.** The stand-ins
`pseudoRecordsBelowAnchor` builds between the record and its anchor carry keys and parents and
nothing else, so a rule that reads a type field on one of them (`integrationResource.kind equals
'channel'`) finds it unknown and the grant is refused, however exactly the `where` requires it.
Annotate the field in the Prisma schema:

```prisma
model IntegrationResource {
  /// @permissions(pseudoField: true)
  kind    String
  /// @permissions(pseudoField: true)
  enabled Boolean
}
```

When an entry's `where` has a root leaf `<the entry's path down to that stand-in>.<field> equals
<literal>`, the stand-in is built with that value. "Every channel of integration i1" is then one
row, anchored at the integration by `integrationResource.integration`, `where`
`integrationResource.kind equals 'channel'` and `integrationResource.enabled equals true`, and the
surface model needs no copied `resourceKind` column.

- **What it means.** "A grant may give this field's value for records it has not seen." It is
  sound because the leaf stays on the stored row: it is required of every copy, and at read it is
  judged on the real record the anchor path walks. A pseudo field adds no authority; it lets the
  grant check believe, for the stand-in, what the `where` will enforce.
- **Its limits.** Root conjuncts only (a leaf inside `any` is not true of every record it lets
  through); a literal `equals` only, with a scalar value; only on the entry's own path, at any
  depth; only stand-ins strictly below the anchor, each built fresh, so the anchor and the rows
  above it are real and never written. The path wins: keys, the parent and a polymorphic kind are
  set after the pseudo fields. Two leaves requiring different values of one field fill nothing, in
  either order. Under a list item nothing is filled.
- **Where it is refused**, when the map is first used: an id (the map's `isId`, or the field
  named by `permissions.idField`; a hand-built map that carries neither is not caught), a
  relation key, a discriminator, a list, a relation, and any scalar but String, Int and Boolean
  (so dates, Json, Float, Decimal, BigInt, Bytes). Enums are allowed. The value is `true` or the
  key is absent. The value's type is not checked against the field: a mistyped value gives a
  refused or a dead row.

**`@permissions(...)` is read strictly.** Three keys: `hydrate: false` on a relation, `down:
[...]` on a list relation, `pseudoField: true` on a scalar. On first use of a map every annotation
on a resource's model is read, and an unknown key, an empty annotation, a malformed value, or
`down` beside `hydrate: false` throws. field-map keeps a malformed value without complaint (`down:
a.b` arrives as a string, `pseudoField: yes` as `'yes'`), so a typo would otherwise be a silently
missing list or pseudo field. Annotations on models that are not resources are not read.

`canGrantEntitlement` judges each pseudo record in two passes:

1. **The writer's table, and what it holds outright above the granted record.** Its table (its
   role), given no `bridgeData`, takes each action on the pseudo record. An entitlement also counts here, as a
   role on its record would, when all of these hold: it is marked `grantsBelow: true`; it has no
   `where`; and the walk meets it on a real row above the granted record (below). (A delegate's permissions capped at a ceiling, from `delegate`, is
   permissions entries too.) A field the pseudo record does not carry fails every positive leaf, so a writer
   whose authority reads a field the `where` leaves open is refused. A rule that needs an actor (`actor:User.id exists`, an id compared to `actor:User.id`) never passes: who the writer is is not
   authority that can be handed on. A null check never passes either: a stand-in carries the keys
   on its path, never its own `id`, so a writer whose authority rests on an empty column grants it
   on the one record it anchors at, not over many. An exclusion cannot supply its own evidence. The stand-in must already carry
   the compared value, for example from a literal equality in the proposed grant.
2. **One held entitlement.** Failing that, the entry is one entitlement the writer holds, passed on
   whole: the same `resource` and anchor (resource, id, path); each granted action one it holds or
   reaches by pure resource delegation (a bare action name, alone or an arm of a top-level `any`: holding
   `manage` grants `read` when `read` is `{ any: ['manage', …] }`); its `where` copied or narrowed
   (every condition of the held `where`, meaning itself or each child of its top `all`, among the
   entry's); and whoever granted the held one still takes each granted action on the pseudo record, so
   a copy needs its granter to still hold the action at that anchor. That liveness walk asks the
   anchor and the action at every link and consults no `where`: a `where` varies too much to prove
   on a pseudo record, so it is judged by its structure alone, and a value the `where` requires that the pseudo record leaves unknown
   (`id in [A, B]`) passes on at any depth. A granter whose only live route is limited by a `where`
   therefore counts as live for records outside it; reads still apply every `where` on the chain
   they walk, so a copy installed under its writer admits no more than that chain. Held entitlements never
   combine: to pass on two, grant two.

**An entitlement that grants below it.** The first pass counts three things: the writer's role;
an entitlement the writer holds on a record above the granted one, with no `where`, marked
`grantsBelow`; and, behind each such entitlement, whoever granted it, judged by the same three.
A member that holds `operate` on its own member row this way grants over its own integrations; a
holder of `manage` on space s1 this way grants `manage` on the integrations of s1 (before, it
could pass on only a copy of `manage` on s1).

- **Above the granted record** means the hydrated rows the entry's anchor row holds under to-one
  relations that own their key, followed up, plus the anchor row itself when the entry sits under
  it by a path. An entitlement met anywhere else never counts: on a pseudo record below the
  anchor, on a row reached through a relation that does not own its key or across a bridge, or on
  the granted record itself (a self-anchored entry's pseudo record is the granted row). So held
  entitlements still never combine, and one is still never re-anchored (held on the integrations
  of o1, never granted for the one integration i1) or stretched to an action that needs more than
  it (`read` on s1 never grants a rule-gated `rename` on s1).
- **No `where`, at every depth.** A held `where` would be read on today's anchor row and then
  left out of the grant: holding `manage` on s1 `where label = draft` would grant `manage` on the
  integrations of s1 while s1 is a draft, and the new row, backed by someone else, would keep
  admitting after s1 stops being one. A row with a `where` is handed on only by the second pass,
  which keeps every held condition. The same holds for the granter behind a counted row, and the
  granter behind that.
- **The mark, and why it is a positive one.** The library sees a `where`; it does not see a lens
  or any other limit the app keeps on a stored row. The app sets `grantsBelow: true` only on a
  row nothing narrows (for example, a row with no lens). A row without the mark never counts in
  the first pass, at any depth, so an app that forgets the mark gets the refusal it had before,
  never a grant that drops a lens. A lensed row is handed on by the second pass, where the lens
  composes along the chain at read. A copy may carry the mark even when the row it copies does
  not: it still grants nothing below, because the owner behind it is unmarked and the mark is
  asked at every depth. Write `grantsBelow: true` or leave the key out; any other value makes
  the row malformed, and `wellFormedEntitlements` drops a malformed row. The mark is no part of what the entry grants: only the
  grant check's first pass reads it. `setup` keeps it, a marked row and its
  unmarked twin are two rows, and neither makes the other redundant.

`resourceDelegationActions(schemaMap, resource, action)` is that pure resource-delegation walk: the
actions on `resource` that `action` delegates to (bare name or top-level `any`), itself included —
holding any of them grants `action`. `capAtRole` keeps a delegate's entries at its ceiling by it.

Permissions evaluates every rule with exact strings (json-rules' `jsonRules.string.caseInsensitive`
and `jsonRules.string.fuzzy` off), whatever the app sets globally, so grant time and read time always agree; a
leaf that wants case-insensitivity says so itself, and such a leaf never narrows.

An action's rule is ReBAC (walks to parents) plus ABAC (`{ rule }` conditions on the record,
conditions on `actor:<Model>`, who acts). Granting checks both on the pseudo record, with no actor, so a
rule that needs an actor never grants; at read time the holder's check walks the writer's table on the real
record with the request's actor. A holder of a granted action reaches no further than its writer
would on that record.

```ts
// assign: high roles need own, others need manage
assign: {
  any: [
    { all: [{ rule: { field: 'role', operator: 'in', value: ['owner', 'admin'] } }, 'own'] },
    { all: [{ rule: { field: 'role', operator: 'in', value: ['member', 'viewer'] } }, 'manage'] },
  ],
}
// An admin (manage) grants assign; its holder assigns member-role records, never owners.

// db:Token.create: { all: [{ rule: { field: 'actor:User.id', operator: 'exists' } }, 'operate'] }
// No one grants db:Token.create: the grant check has no actor, so the person-only rule never passes.
```

## Helper: delegation, full or specified

A delegate (a token, an integration) acts from its owner's permissions (a user, a member, an
organization, another delegate). The library resolves what those permissions become; the app loads
the owner's rows and decides who may make what. Permissions are data:

```ts
type Permissions = { entries: PermissionEntry[]; owner?: Permissions }[];
```

A group without `owner` is role grants; a group with one is entitlements, backed by the
permissions of whoever granted them. `applyPermissions(permix, permissions)` applies each group
in order, building every owner's permix from its own permissions; `permixOf(permissions)` returns
a fresh permix with the permissions applied. An owner reached more than once per call (or across
sequential calls sharing a `BuiltOwners` map) is built once when it is the same `Permissions`
object, so build each owner's permissions once and reuse the object: two delegates of one owner,
or the two sides of a diamond, then share it. An owner reached again while it is still being built
is a cycle in the data; that edge backs nothing and cyclic owners are never cached. If an owner build
throws, partially installed entries roll back; sharing one `BuiltOwners` map across
concurrent calls throws immediately.

```ts
const permissions = delegate(schemaMap, ownerPermissions, {
  full: row.full,
  ceiling: row.ceiling,
  entitlements: wellFormedEntitlements(row.entitlements),
});
const permix = await permixOf(permissions);
```

- **`full` is the only way through whole.** A full delegate's permissions are its owner's, the
  owner's own entitlements included.
- **A ceiling never carries entitlements.** Without `full`, the owner's role grants are kept
  at the ceiling and its entitlement groups are dropped. `capAtRole(schemaMap, entry, ceiling)` keeps
  action `x` on the entry's resource when the ceiling (the action the delegate's role maps to)
  reaches `x` by pure resource delegation (`resourceDelegationActions`) and the entry holds something that does: `own`
  at `operate` keeps `operate` and `read` where `read` delegates to `operate` and `operate` to
  `manage` to `own`; `read` at `operate` stays `read`; an entry on a resource without the ceiling
  action is dropped. No role ladder: the schema's chain is the only order. A conditional action is
  not held.
- **A delegate's own entitlements are backed by its owner's permissions** and re-checked live like
  any other: an owner that loses the action takes the entitlement with it.
- **Silence never widens.** No `full`, no ceiling and no entitlements is the empty permissions.

Delegates chain: a token on an integration of a member is `delegate(schemaMap, delegate(schemaMap,
member, integration), token)`. A full token on a full integration is the member's permissions; a
ceiling anywhere on the chain caps what is below it and drops the entitlements above it; a token's
entitlements are backed by the integration's permissions, whatever that resolved to.

The library resolves `full`; who may set it is the app's policy, written as an action in its
schema (a `delegateFull` action on the owner, say, checked before the row is saved). The columns a
delegate model needs:

| Column | Holds |
|---|---|
| `full` | boolean: the owner's permissions whole |
| `ceiling` (or a `role` the app maps to its action) | the action the owner's role grants are kept at, or none |
| `entitlements` | stored entitlement entries, filtered by `wellFormedEntitlements` before resolving |

`wellFormedEntitlements(value)` keeps the entries of a stored value `setup` would accept, without
the redundant ones; anything but an array is none.

## Tenant boundaries

The library has no notion of a tenant. A boundary is whatever junction rows your app turns into
tables, and there are two kinds:

- **Acting for a tenant (membership).** A member of an organization holds a role *at* the
  organization: table entries on `db:Organization`, installed from the membership row. Whatever the
  schema lets the organization's role reach, the member reaches.
- **A tenant passing on actions on its own resources (delegation, licensing).** A distributor that
  licenses its products to an organization does not give the organization a role at the
  distributor. It gives it entitlements on its products, anchored at the distributor and **owned by
  the distributor's table**, installed from the license row. The organization then passes them on
  to its members the same way, as entitlements owned by the organization.

Pick by asking whose behalf the action is on. If the holder acts as the tenant, it's a membership.
If the tenant hands out actions on things it owns, it's an entitlement owned by the tenant.

What keeps a boundary closed:

- **The owner re-walk is the crossing check.** At every read, each entitlement's owner must still
  allow the asked action on the record, through the normal walk, at every link of the chain. Revoke
  the license, demote the owner, or cut any link, and everything downstream of it stops at once.
- **The anchor is the last mile.** An entitlement reaches only records under its anchor, so a record
  moved to another tenant, even one the owner also controls, is out of reach.
- **Junction rows are written under an action on the granting side.** An agent that issues
  licenses writes the license row under an action the schema gives it on the distributor. The
  license's entitlement is owned by the distributor, not the agent, so it outlives the agent, and the
  agent's authority is judged when the row is written.

Boundaries compose: distributor to vendor to buyer to member to token is a chain of such links, each
re-checked live. `test/boundaries.test.ts`, `test/crossTenant.test.ts` and `test/licensing.test.ts`
build these scenarios.

## What a rule may read: the relation lens

The hydrator loads every to-one relation of every row it reaches (below). What a rule may *name*
is narrower, and it is a plain json-rules lens: for each resource, a `LensNarrowing` anchored at
its model whose `root.relations` spell every chain of to-one relations that owns its key, leads to
a resource in the map and is not `hydrate: false`, never passing one model twice on a chain. It is
built from the schema map the check uses (synthetic models included),
on first use, and cached with the map. Lists are not spelled in it. Scalar columns (Json and scalar
lists included) on any reachable record model (including followed relations such as `db:User`) and
on supplied models are readable so ABAC is untouched: the lens bounds relation hops, undeclared
lists, and unknown fields, not scalar columns. To keep a sensitive column (such as `passwordHash`)
unreachable to rules, tag its relation `/// @permissions(hydrate: false)` or omit the column from
the generated or supplied `FieldMap`. Bridges are their own mechanism.

- **How deep, and the limits.** Chains of up to 20 relations; a row's lens is counted one kind per
  false-polymorphic model (using internal `countRelationsOneRowHydrates` / `relationLensLimits`),
  warned over 1,000 in `validateSchemaMap` `warnings`, and refused over 10,000. Each limit throws
  or warns, naming the resource; nothing is cut.
- **Judged with json-rules.** Every path a stored rule reads (field and value side, every spelling
  json-rules reads) is judged with `validateRuleInLens`; a `{ rel }` path with `walkLensPath`.
  Refused, each with its fix: a list (use the list arm), a relation outside the lens (keyed on the
  other side, `hydrate: false`, not a resource), an index into a relation or past a column, and a
  key the model does not have, at the root too, wherever the rule came from (a rule passed to
  `check` included): a value a rule reads is a field in the map. Codes: `lens`, `relation` (a `{ rel }` hop), `down`.
- **From the row a hop lands on.** A rule is judged from the row it is read on: a schema rule at
  its own resource, so `db:Organization.read` reading `creator.name` is judged at the organization, however the walk
  got there. One `{ rel }` hop lands on any row the hydrator loads, a self-relation too
  (`{ rel: 'parent' }`); a longer one is one path in the lens. Under a list item the lens is the
  rest of the declared `down` paths at each landing.
- **The actor.** In a `{ rule }`, `actor:<Model>` is a supplied model's own columns at the row
  the rule is read on, for each supplied model a supplied bridge from that row's model or map gives (see [Supplied maps](#supplied-maps-data-the-call-gives-who-is-acting-for-one)).
  A `where` reads the record alone, so an `actor:` path there is refused.

**Where it runs.** A schema on first use: it throws, and `permissions` and `bridges` are frozen so
the map is judged once;
the list arm's `condition` and the actions it follows are judged against the declared `down`
paths. A rule passed to `check`: it throws (judged once per rule object). A row's
`permissionRules` and an entitlement's `where` are judged at their own resource, as when the row is
reached directly: one that reads outside the lens widens nothing, or never holds (a `where` is
frozen when first judged; `whyEntitlementWhereLeavesLens(schemaMap, resource, where)` says why, for an app that
validates a row before saving it). On a list item
only the declared paths are loaded, so an arm reading anything else is unknown there and its
siblings still decide. A `permissions` key that names no map, names a model its map does not
have, or sits in a map that is not in `fieldMaps` without being the far end of a joined bridge from one, is
refused: a name that is no model has no lens, so nothing its rules read could be refused.
`validateActionRule` with `{ schemaMap, resource }` reports what a check refuses in a stored rule, in one
call (see [Also exported](#also-exported)). `validateSchemaMap` also reports an operator json-rules' gate finds unfit for its field
(`operator_kind_mismatch`). `setup` and `wellFormedEntitlements` have no map, so they cannot.
`check()` reads the hydrated row itself.

**A path back to a model** (`org.creator.org.name` from a user, `rel: 'org.creator'` from a user)
is not in the lens: a rule reads it from the row it reaches instead, by two hops. Nothing needs one
yet. If a rule ever does, it would be declared on the Prisma relation, as `down` declares a list,
and the lens builder would spell that leaf.

## Helper: hydration (Prisma example)

`check` walks relation **fields on the record you pass in**; it never queries. The dependable pattern
is to make under-hydration impossible: recursively load every to-one relation that
owns its foreign key (the record's ownership closure) before checking, instead of maintaining
per-action include shapes. Then a missing relation can only mean the key is null: a real deny, not a
loading artifact.

`makeHydrator` is that pattern over the **same field maps** the checks walk, so the two can't drift. It takes one field map and its name, `makeHydrator({ mapName, fieldMap, loadMany })`, and returns `{ hydrate, hydrateMany }`: it hydrates that map's resources and throws for any other; one hydrator per field map, every resource it reads and loads named `<mapName>:<Model>`. It only hydrates: it does not check the schema map's names, which `validateSchemaMap` reports and building a check refuses. It still reads `@permissions` annotations strictly, since a `down` it cannot read is a list it cannot load.

The hydrator walks the relation graph **breadth-first, layer by layer**, sharing one loaded-row map and one hydrated-row map across the whole hydration (and across every record of `hydrateMany`). `loadMany(resource, wheres, down)` is one batched read of a resource's records by their target columns (`[{ id }, …]`, or every column of a composite key): every `where` in one call shares the exact same column names and is deduplicated within its layer. Return an array of the **same length and order** as `wheres`, with `null` where no record exists (wrong lengths or non-row entries throw loudly). `loadMany` is the cache seam: the hydrator deduplicates across layers and across all records of a `hydrateMany` call, and your wrapper caches across calls (e.g. Redis `MGET` + Prisma `findMany` for misses).

`loadMany` takes a third argument, `down`: what the resource declares with
`/// @permissions(down: [...])`, as its declared lists by list field name, each with the paths
under an item as nested relation names (`{ participants: { chatMember: { shopper: {}, staffUser: {} } } }`;
`{}` for a resource that declares none). The hydrator knows no ORM, so how the rows are read is
yours; `prismaIncludeOfDown(down)` gives the Prisma `include` (undefined when there is nothing to
include). Return each row with every list on it:

- every item under the list's field name, and on each item the row on every declared path;
- nothing truncated: a truncated list denies real members;
- a row that comes back without a declared list throws, so a `loadMany` that ignores the argument
  fails loudly instead of denying everyone.

```ts
import { parseEndpointKey } from '@inixiative/json-rules';
import {
  makeHydrator,
  makeRebacCheck,
  prismaIncludeOfDown,
  type Row,
  type SchemaMap,
} from '@inixiative/permissions';
import { lowerFirst } from 'es-toolkit';
// written by `bunx field-map generate` after `prisma generate`
import { prismaMap } from './generated/prismaMap.gen';

const schemaMap: SchemaMap = {
  fieldMaps: { db: prismaMap },
  polymorphismRegistries: { db: polymorphismRegistry }, // your false-polymorphism registry, if you have one
  permissions,
};

// `db:Document` is read through `prisma.document`
const delegateOf = (resource: string) => prisma[lowerFirst(parseEndpointKey(resource, '').modelName)];

// Every `where` in one `loadMany` batch has the same key columns: use `{ [col]: { in } }` for a
// single-column key and `{ OR: wheres }` for a composite key.
const prismaWhereOf = (wheres: readonly Row[]) => {
  const cols = Object.keys(wheres[0]!);
  return cols.length === 1 ? { [cols[0]!]: { in: wheres.map((w) => w[cols[0]!]) } } : { OR: [...wheres] };
};

const check = makeRebacCheck(schemaMap);
const { hydrate, hydrateMany } = makeHydrator({
  mapName: 'db',
  fieldMap: prismaMap,
  // `cachedMany` skips the DB call when `missed` is empty and aligns returned rows back into
  // positional `wheres` order (`null` where missing).
  loadMany: (resource, wheres, down) =>
    cachedMany(resource, wheres, (missed) =>
      delegateOf(resource).findMany({ where: prismaWhereOf(missed), include: prismaIncludeOfDown(down) }),
    ),
});

const document = await hydrate('db:Document', await prisma.document.findFirstOrThrow({ where: { id } }));
check(permix, { resource: 'db:Document', record: document }, 'manage');

const documents = await hydrateMany('db:Document', await prisma.document.findMany({ where: { spaceId } }));
const readable = documents.filter((doc) => check(permix, { resource: 'db:Document', record: doc }, 'read'));
```

Because each row carries its lists, a cache behind `loadMany` clears the parent's entry when an item,
or a row under one, changes.

- **What it follows:** every to-one relation with its foreign key on the record (`fromFields`) that
  leads to a resource in the map, and every declared list, one jump down (see
  [Crossing a list](#crossing-a-list-some-item-passes)). Other lists, back-relations and models
  outside the map are not followed.
- **It owns what it follows.** A followed to-one relation holds the row the hydrator loaded, or
  nothing, and a declared list holds the items of a row `loadMany` returned: a value the record
  already carried there is dropped. A request body spread into a record
  (`hydrate('db:Message', { ...body })`) can therefore not bring its own `conversation` with a
  participant list in it. For each record you pass, the hydrator reads its own stored
  row once (batched into the first layer alongside the records' direct to-ones), by its identity, and takes the lists from it; a record with no key yet, or one `loadMany`
  returns `null` for has `[]`. Everything else is left as given (a holder's
  `targetEntitlements` the app loaded, a relation keyed on the other side); no stored rule may
  name it ([the lens](#what-a-rule-may-read-the-relation-lens)). Columns are left as given too:
  build the record from the stored row, and take from a request body only the fields the caller
  may set. Under a list item every relation the declaration does not load, to-one or list, is
  dropped, whatever `loadMany` returned, and a list arm met there denies.
- **The budget counts rows.** `hydrationLimits.loads` is the most rows one record's hydration takes in:
  each loaded row, each item of a list and each row under it, counted wherever it appears. For
  `hydrateMany`, the budget scales by `records.length`.
- **Check the schema against the map:** `validateSchemaMap(schemaMap)` returns every read outside
  the lens and every action named where it isn't defined, which would otherwise deny forever,
  along with every rule `validateActionRule` refuses and every bridge or name the map refuses. Run it in a test or at boot.
- **Composite keys and non-id targets** load by every column the target names (`toFields`); a key with
  one column null loads nothing.
- **Polymorphic records** get every relation whose columns are set, whatever the kind: hydration does
  not know which check comes next.
- **Skipping an edge:** a relation tagged `/// @permissions(hydrate: false)` in the Prisma schema (a
  field-map annotation) is not followed, and so is outside the lens: no rule reads it and no
  `rel` walks it. Use it for an edge that is not part of ownership, or to break a loop in the
  schema.
- **Cycles:** a stored row is one object wherever the hydrator reaches it, so a loop is the real
  cyclic graph and every row loads once per key it is reached by (a to-one that joins on a column
  other than the row's identity reads it under that key). The root is your record, not a stored row, so an edge
  back to it loads the row. Under a list item the declared paths are loaded as written and never
  linked. A hydration that takes in more than `hydrationLimits.loads` rows per record (10,000 by
  default; scaled by `records.length` for `hydrateMany`) throws. A cyclic record is not
  `JSON.stringify`-able; serialise the row, not the hydrated record.

Records are plain data: `check` reads the record it is given and cannot tell a loaded row from
one written by hand under a relation the lens holds. Hydrate what came from a request,
and declare in the map any computed value a rule reads.

## Also exported

- `validateActionRule(rule, context?)` checks a serialized `ActionRule` (tenant/row overrides)
  the way json-rules `validateRule` checks a condition, and returns the same `{ ok, errors }`: the
  shape and the required guards in every `{ rule }` condition. Given where the rule sits,
  `{ schemaMap, resource, action?, rowRules?, additionalRules? }`, it reports everything a check refuses
  in one call: also every read outside the lens at `resource`, and, given `action`, a rule that
  delegates back to its own action through the map's rules, the record's other rules or the
  additional rule sets. A rule kept outside the map (a transition's permission side, a draft) is
  the same call with no `action`. An action that does not exist is not reported, since a check
  denies it rather than refusing. No schema library involved.
- `validateSchemaMap(schemaMap)` checks a whole map, for a test or boot: its names and bridges, every rule
  as `validateActionRule` checks it (cycles included), every read inside the lens, and every
  action a rule names defined where it lands, each issue reported once. Same `{ ok, errors }`, each
  issue's `path` starting `resource.action`, plus `warnings`.
  `whyEntitlementWhereLeavesLens(schemaMap, resource, where)` is the lens check of one entitlement
  `where`, for an app that validates a row before saving it.
- `lensesAtRow(schemaMap, resource)` returns the json-rules lenses a read is judged in at one row: `rule`
  (with the supplied models its resource is given, `actor:Acting` and `actor:<Model>`) for a `{ rule }`, `lens` for a `where` or a path. `lensesAtListItem(schemaMap,
  resource, rel)` returns them at an item of a declared list — either a list field on `resource` or
  a followed to-one prefix ending in a declared list (`artifact.artifactEffectivePermissions`) — or
  null when invalid or not declared. An editor authors rules
  in them, so it offers exactly what `validateSchemaMap` accepts (rules-builder's permission builder
  does).
- `relationHopsFrom(schemaMap, at, walked?)` returns the segments a `{ rel }` may take next from the
  row `at` (a `lensesAtRow` or `lensesAtListItem` result) after the dotted `walked` path: each
  followed to-one relation and bridge whose walk `validateSchemaMap` accepts, with the resource it
  lands on. `declaredListsOf(schemaMap, resource)` returns the fields a list arm may cross.
- `relationDelegationResources(schemaMap, resource, actionOrRule?)` returns every resource (`map:Model`)
  reached by relation delegation (`{ rel, action }` hops, joined bridges, and declared `down` list
  arms, following resource delegations and both `any`/`all` arms) from `resource`, itself included.
  Pass an action name or inline `ActionRule` to narrow to what that rule reaches, or omit it to
  walk every action declared on `resource` (reads the static schema map only, not runtime
  `additionalRules` or per-row `permissionRules`).
- `schemaRuleIssues(schemaMap)` returns the issues of every rule in `schemaMap.permissions` that is not well
  formed or lacks a required guard. Field maps and cycles are checked separately.
- `orActionRules(...rules)` ORs `ActionRule` values together, dropping absent/deny arms, absorbing
  `true`, and flattening plain nested `any` groups (`null` when empty).
- `ruleFieldEqualsValue(field, value)` builds a positive literal equality leaf (`{ rule: { field,
  operator: 'equals', value } }`), paired with `ruleFieldEqualsPath(field, path)`.
- `permissionRuleOptions()` returns the `json-rules` base validation options for positive conditions,
  including `equals null` paired with `exists` on `permissions.idField`. Use `validateActionRule` with context
  to include guarded exclusions in actions. Entitlement editors use
  `entitlementProblem(entry)` and `whyEntitlementWhereLeavesLens(schemaMap, entry.resource, entry.where)`
  to check the full `where` including exclusions.
- `suppliedMapNamesOf(schemaMap)` returns the names of a schema map's supplied maps (those a
  supplied bridge ends in, plus maps joined from them), for editors that list only record maps as
  resources.
- `ReflectionRefusal`, `ReflectionRefusalCode`, `InvalidStoredRule`, `Hydrator`, and
  `EntitlementCandidate` are exported for typing reflection refusal handlers, stored-rule quarantine
  callbacks, hydrator handles, and reverse-reflection candidate batches.
- **Exported types:**
  - Core schema & rules: `SchemaMap`, `PolymorphismRegistry`, `PolymorphicAxis`, `ResourcePermission`, `ActionRule`, `RuleCheck`, `RelationCheck`, `ListCheck`, `AdditionalRules`, `CheckOptions`, `Subject`, `Anchor`, `Row`, `ActionRuleContext`.
  - Permix & entitlements: `Permix`, `PermixLike`, `ActionState`, `GrantEntry`, `EntitlementEntry`, `PermissionEntry`, `SetupOptions`, `Entitlement`, `Permissions`, `BuiltOwners`.
  - Check, paths, grant & reflection handles: `RebacCheck`, `RebacPaths`, `PathsOptions`, `Admission`, `Chain`, `CanGrantEntitlement`, `AdmittedRecordsOptions`, `AdmittedRecordsSubject`, `RebacAdmittedRecords`, `RebacAdmittedActors`, `AdmittedActors`, `ActorRequirement`, `ActorGrant`, `EntitlementCandidate`.
  - Builders, lenses & hydration: `KindBranch`, `KindRules`, `LensesAtRow`, `PositionUnderListItem`, `RelationHop`, `Hydrator`, `PrismaIncludeOfDown`.
- `PermissionsEngineGlobals` types the engine setting this package registers,
  `permissions.idField` (see [The check engine](#the-check-engine)), so
  `engineGlobals.set('permissions.idField', 'uuid')` typechecks without redeclaring it.

## Performance

`bun run bench` (in `bench/`, beside `test/`) times a check by walk depth, entitlements held, and
`{ rule }` evaluation depth; add a `*.bench.ts` beside it to measure your own shapes. On an Apple
Silicon Mac (`bun 1.4.4`, `arm64`, `v1.4.0`, 2026-12-21), p50 per check:

| Case | p50 cost |
|---|---|
| `engineGlobals.with` overhead alone | 0.21 µs |
| Allowed `read` walk, 0 / 1 / 2 / 4 / 6 hops | 3.7 / 5.2 / 6.3 / 8.3 / 9.9 µs |
| Denied `read` walk, 0 / 1 / 2 / 4 / 6 hops | 4.9 / 9.2 / 14.6 / 22.5 / 32.0 µs |
| Denied 3-hop walk, 10 to 10,000 entitlements on other resources | 19.7 µs (flat) |
| Denied 3-hop walk, 10 to 10,000 entitlements on same resource (anchor missed) | 20.5 µs (flat) |
| Allowed 3-hop walk, 10 to 10,000 entitlements on same resource (match last) | 25.0 µs (flat) |
| `{ rule }` attribute check at 1 / 3 / 6 hops up | 4.4 / 4.2 / 4.1 µs |

An allowed check stops at the first grant that answers. Entitlement lookup uses a lazy per-holder
anchor index (built on first entitlement check), so lookup cost stays flat (~20 to 25 µs) from 10
to 10,000 held entitlements.

## License

MIT
