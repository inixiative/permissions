# Verbs

Every operation this library performs has one verb, one name that says the action, and one
implementation. `test/verbs.test.ts` enforces it: every exported function must appear in this file,
and each internal verb below lives only in the module that owns it. Nouns (resource, action, grant,
entitlement, anchor, actor, permix) are in the [Vocabulary table](./REFERENCE.md#vocabulary).

Before naming anything here, read this file and json-rules' `docs/VERBS.md`. Use the verb that
exists; add a row when the operation is new. A name is close to a full sentence: what it does to
what.

## Public API

| Verb | Name | What it does |
| --- | --- | --- |
| check | `makeRebacCheck` | Build the check for a schema map (the field maps, the polymorphism registries, the bridges and the rules, in one object): may these permissions take this action on this record. |
| check | `makeRebacPaths` | Build the same walk returning every path that admits the action, for attribution; throws `PathLimitError` past its limit. |
| reflect | `makeRebacAdmittedRecords` | Build the exact admitted-record reflector: turns a `permix`, resource, action or rule, optional supplied `bridgeData`, optional `additionalRules`, and optional `rowRuleShapes` into a `json-rules` `Condition` ready for `toPrisma` (and `toWhereSql` when no whole-Json `rowRuleShapes` guard is emitted; with optional `onInvalidStoredRule` quarantine), or throws `ReflectionRefusal` when exact static reflection is impossible. |
| reflect | `makeRebacAdmittedActors` | Build the reverse reflector: given a hydrated `subject` (with optional partial supplied `bridgeData`, e.g. `actor:Clock` or `actor:Acting`) and an action or rule, returns `{ requirement, entitlementCandidates }` — the exact entitlement-free `ActorRequirement` over non-superadmin `permix` grants and omitted supplied models, plus a flat superset of entitlement candidates whose matching rows' holders are confirmed at the root via `makeRebacCheck`. |
| check a grant | `makeCanGrantEntitlement` | Build the grant check: may this writer hand out this entitlement on one pseudo record. |
| install | `createPermissions` | Create a permix: the installed form of one holder's grants and entitlements that a check reads. |
| apply | `applyPermissions`, `permixOf` | Apply a `Permissions` value (groups of entries, each backed by its owner) onto an existing permix; build a fresh permix from all groups. |
| delegate | `delegate` | The entries a token or integration acts from: its owner's in full, capped at a ceiling, or its own entitlements. |
| cap | `capAtRole` | Keep a delegate's entries at the action its role maps to. |
| reach | `resourceDelegationActions` | The actions on a resource that an action delegates to by pure resource delegation (bare name or top-level `any`), itself included — holding any of them grants the asked action. |
| reach | `relationDelegationResources` | Every resource (`map:Model`) reached by relation delegation (`{ rel, action }` hops, joined bridges, and declared `down` list arms, following resource delegations and both `any`/`all` arms) from a resource and optional action or inline rule, itself included; static schema map only. |
| narrow a grant | `delegatedWhere` | The `where` of a grant passed on from a held one: the added conditions, then the held `where`'s conjuncts, flat. |
| build pseudo records | `pseudoRecordsOfEntitlement`, `pseudoRecordsBelowAnchor` | The pseudo records a grant is checked on, built below its hydrated anchor along the entry's path; the first for an entitlement entry, the second for a record about to be created. |
| hydrate | `makeHydrator` | Build the `{ hydrate, hydrateMany }` loader for one field map (`{ mapName, fieldMap, loadMany }`) that walks followed to-one relations layer by layer and puts on every record each relation the lens follows, so a check never reads a relation that was not loaded; `hydrationLimits` is its per-record load budget (`hydrateMany` scales by `records.length`). It only hydrates: the schema map's names are `validateSchemaMap`'s to report. |
| build an include | `prismaIncludeOfDown` | Turn the `down` that `loadMany` is given into a Prisma `include` for the read of the rows; undefined when the resource declares no list. The hydrator itself knows no ORM. |
| look up | `permissionRuleOptions` | Base positive json-rules options, including null checks beside `exists` on the row key. Use `validateActionRule` or `entitlementProblem` for guarded exclusions. |
| validate | `validateActionRule` | What a check refuses in one action rule: malformed or missing a required guard, given where it sits (`{ schemaMap, resource, action?, rowRules?, additionalRules? }`), also a delegation back to its own action and every read outside the lens at its resource. The one call for a stored rule, a draft, or a rule kept outside the map (a transition's permission side). |
| validate | `validateSchemaMap`, `schemaRuleIssues` | Every issue in a schema map (its names and bridges, then the rules' shape, cycles, reads outside the lens, undefined actions); the shape issues alone, reading only the map's rules. |
| validate | `entitlementProblem`, `wellFormedEntitlements` | Why one entitlement entry is malformed, or null; the well-formed entries of a list. |
| validate | `whyEntitlementWhereLeavesLens` | Returns null for a valid `where` or a reason for refusing its shape, field access or exclusion literals. |
| fan out | `makeKindRules` | The standard polymorphic rules, kinds read from the three tables it takes (`{ fieldMaps, polymorphismRegistries, bridges }`, a whole schema map included): a resource's polymorphic axis, or a supplied model's enum field: `ruleForEachKind` (one branch per kind, each checking its own kind first), `ruleKindIsOneOf`, `ruleActionThroughEachKind` (the same action through each kind's own relation). A kind check compares to a literal kind, which fails on a missing value, so it holds no `exists`; `ruleFieldEqualsPath` does. Throws for a kind the tables do not have. |
| match | `ruleFieldEqualsPath`, `ruleFieldEqualsValue` | A field equals what a path reads (checked to exist first, since two missing values match), or equals a literal non-null value. |
| combine | `orActionRules` | ActionRules OR-ed together, dropping absent/deny arms, absorbing `true`, and flattening plain nested `any` groups (`null` when empty). |
| lens | `lensesAtRow`, `lensesAtListItem` | The json-rules lenses a read is judged in at one row (`lens` for a `where` or a path, `rule` with the supplied models the resource is given for a `{ rule }`); at an item of a declared list (including after a to-one prefix), or null when invalid or not declared. For an editor that authors rules in the lens they are judged in. |
| offer | `relationHopsFrom`, `declaredListsOf` | The segments a `{ rel }` may take next from a row (to-one relations and bridges whose walk `validateSchemaMap` accepts), each with the resource it lands on; the declared lists a list arm may cross. |
| compare | `coversEntitlement`, `withoutRedundantEntitlements` | Whether one entitlement covers another; a list without the entries another one covers. |
| tell supplied maps apart | `suppliedMapNamesOf` | The names of a schema map's supplied maps: those a supplied bridge ends in, and those joined from one. For an editor that offers only maps of records as resources. |

`PathLimitError` is thrown by `makeRebacPaths` when more paths admit an action than its limit. `ReflectionRefusal` is thrown by `makeRebacAdmittedRecords` and `makeRebacAdmittedActors` when exact static reflection is impossible.

## Internal verbs and their owners

| Verb | Owner | Rule (`test/verbs.test.ts`) |
| --- | --- | --- |
| read a model or a field of the schema map | `@inixiative/field-map` (`modelOf`, `fieldOf`; kind tests `hasColumn`, `isScalarField`) | No `.models[...]` or `.fields[...]` index read in `src`: every read is own-property, through field-map's readers. |
| compose a separated key | `@inixiative/field-map` (`separatedKey`, `separatedKeyParts`) | No `\u0000`, `\x00` or `\0` separator in `src`: every separated key goes through field-map's `separatedKey`. |
| name a model across maps | json-rules `endpointKey` / `parseEndpointKey` / `relationTargetOf` (`map:Model`); `src/core/resourceNames.ts` (`mapAndModelNamed`, `isSuppliedMap`, `fieldMapOfResource`, `modelOfResource`, `fieldOfResource`, `modelsNamedIn`, `whyNameIsNoModel`, `axisOf`) | No `${map}:${model}` built by hand in `src`; whether a resource name holds a map is decided in `resourceNames.ts` alone (`whyNameHasNoMap`; `validateActionRule` only tells a list arm that starts on a supplied row by its colon); no renaming table between a resource and its model. |
| tell supplied maps from maps of records | `src/core/resolvedSchemaMap.ts` (`resolvedSchemaMap`, once per schema map; `recordMapNamesOf`, `suppliedMapNamesOf`) | — (every reader inside the library takes the `ResolvedSchemaMap`: record `fieldMaps`, `suppliedFieldMaps`, joined `bridges`, declared `suppliedBridges`) |
| say which bridges a rule reads and which a `rel` crosses | `src/core/supplied.ts` (`bridgesBetweenSuppliedMaps`, `bridgesWalkedFromRecords`; the supplied models a rule at a resource is given, `suppliedModelsGivenAt`, `suppliedSetAt`; whether a supplied path's models and bridges are given in `bridgeData`, `suppliedPathInBridgeData`, `isSuppliedPathGiven`); what is wrong with them, `src/core/schemaMapProblems.ts` (`problemsOfBridges`) | `.bridges` read nowhere else in `src`, but `resolvedSchemaMap.ts`, `schemaMapProblems.ts` and the walker freezing it with the rules. |
| say what is wrong with the map's names and bridges | `src/core/schemaMapProblems.ts` (`problemsOfMapNames`: a map name that is no name, a polymorphism registry for a missing map or model, a supplied bridge that ends in a map of records or in no field map; `problemsOfBridges`: a joined bridge with one end supplied), in the words of `src/core/errors.ts`; reported by `validateSchemaMap` (`src/core/validateSchemaMap.ts`) | Building a check throws the first name problem and its first use the first bridge problem; the hydrator checks neither; `validateSchemaMap` reports them. A malformed `@permissions` annotation is read strictly by the index (`relations.ts`), which throws. |
| find a rule that delegates back to its own action | `src/core/issuesOfDelegationBackToOwnAction.ts` | — (used by `validateActionRule` and `validateSchemaMap`, over `delegationReach`) |
| decide which relations hydration follows | `src/core/relations.ts` (`followedToOneRelationOrWhyNot`, `followedToOneRelationsOf`, `listOf`) | No `.fromFields` read elsewhere but `permissionsAnnotation.ts`, which refuses a pseudo field on a relation key: an owning key is classified once. |
| read a `@permissions(...)` annotation | `src/core/permissionsAnnotation.ts` (`permissionsAnnotation`, `skipsHydration`, `whyFieldIsNoPseudoField`) | No `annotations.permissions` read elsewhere. |
| build a json-rules lens and judge a path against it | `src/core/lens.ts` | `validateRuleInLens` and `walkLensPath` are called nowhere else. |
| spell a relation tree | `src/core/lens.ts` (`spellEveryFollowedRelationChain`) | json-rules' model defaults enter each model once; every route is spelled under `root` here, as json-rules' docs say to. |
| freeze, then judge once | `src/core/freezeThenJudgeOnce.ts` | `Object.freeze` nowhere else: a schema, an inline rule and a `where` are frozen by the one function that memoises their judgement. |
| remember an answer by two keys | `src/core/freezeThenJudgeOnce.ts` (`answerOnce`) | — (used by `freezeThenJudgeOnce`, `resourceDelegationActions`, `relationDelegationResources`, `followedToOneRelationOrWhyNot`, the lenses built once per map, the supplied sets, the walker's inline-rule keys and the per-check row caches) |
| walk a rule | `src/core/evaluate.ts` (`evaluate`), entered through `src/core/walker.ts` (`makeWalker`, `makeCheckedMap`) | — (one engine walk for `check`, `paths`, both grant passes, and `admittedActors` via optional `WalkLeaves`; `makeCheckedMap` is shared with `makeRebacAdmittedRecords`) |
| reflect a rule | `src/core/reflectCondition.ts` (`reflectCondition`, `isSuppliedPath`, `stripCurrentScope`), `src/core/reflectionErrors.ts` (`ReflectionRefusal`, `InvalidStoredRule`), `src/core/admittedRecords/` (`admittedRecords.ts`: `makeRebacAdmittedRecords`, `reflectRecords.ts`: `reflectRule`), `src/core/admittedActors/` (`admittedActors.ts`: `makeRebacAdmittedActors`, `requirementAlgebra.ts`: `requirementAlgebra`, `reflectSuppliedList.ts`: `reflectSuppliedList`) | — (exact admitted-record and admitted-actor reflection; reuses `grantsOf`, `entitlementsForAction`, `holdsOnSuppliedList`, `anchorPathRelations`, `anchorsReachedFrom`, `resourceDelegationActions`, `additionalRuleMapsFor`, `suppliedPathInBridgeData`/`isSuppliedPathGiven`, `isDateTimePathInRuleLens`, `scopeToCurrentElement`, and `json-rules`'s `mapCondition`/`mapLeafSources`/`hasNoOperand`/`listBindings`/`listFields`/`andCondition`/`orCondition`/`simplifyCondition`/`prefixConditionFields`) |
| compute a structural key | `src/core/canonicalKey.ts` (`canonicalKey`) | — (returns a deterministic structural key for plain JSON-like values plus genuine `Date`/`RegExp`/`BigInt`, or `null` for non-plain/cyclic/poisoned values — stricter than `assertPlainData`; shared by `admittedRecords/` and `admittedActors/`) |
| scope list-item rules | `src/core/scopeToCurrentElement.ts` (`scopeToCurrentElement`) | — (rewrites bare item value paths to `$.` when wrapping a list-item condition inside json-rules' `arrayOperator`; shared by `admittedRecords/` and `admittedActors/`) |
| validate and collect additional rules | `src/core/additionalRules.ts` (`assertAdditionalRulesSource`, `snapshotRowRuleShapes`, `additionalRuleMapsFor`, `assertOrReportStoredActionRule`, `validatedAdditionalRulesFor`) | — (shared by `walker.ts`, `evaluate.ts`, `grant.ts`, and `admittedRecords/`) |
| hop to a related row | `src/core/evaluate.ts` (`{ rel }`, the list arm, `holdsOnSuppliedRow`, `holdsOnSuppliedList`), `src/core/bridgeHop.ts` (a bridge) | — |
| remember a node's answer for one check | `src/core/evaluate.ts` (`walkAction`; `isNodeOnPath` is the counted test for a node on the path, `entitled`'s owner test included; a remembered answer's footprint is read against `visited` uncounted; the per-check state is `WhatOneCheckRemembers`) | — (a node reached after a hop: kept when no test in its walk found a node on the path, reused while no answer in its footprint is on the path; nothing outlives the check) |
| consult an entitlement | `src/core/entitled.ts` (`entitled`, `entitlementsForAction`), `src/core/permix.ts` (`entitlementAnchorIndexOf`) | — |
| list the actions an entry holds | `src/core/actionsEntryHolds.ts` | — (used by the grant check and `coversEntitlement`) |
| walk an anchor path on a record | `src/core/anchorPath.ts` (`anchorPathRelations`, `rowsAlongAnchorPath`; `anchorAtPath`, anchor lookup with `kinds` and `field`; `anchorsReachedFrom`, every reachable valid anchor with `kinds` + declared `down` + same-resource path pruning + cycle refusal; `rowsAbove`, the rows above a granted record) | — (used by `entitled`, the grant check, `pseudoRecords.ts`, `admittedRecords/`, and `admittedActors/`) |
| walk the delegation graph | `src/core/resourceDelegationActions.ts` (`delegationReach`) | — (used by `resourceDelegationActions` and `validateActionRule`'s cycle test) |
| identify a row | `src/core/rowKeys.ts` (`identityColumnsOfRow`, `identityKeyOfRow`, `keyFromResourceAndColumns`), `src/core/recordId.ts` (`recordId`: non-empty string id for permix, `hasNoValue`: null, undefined or `''` is no value); on a walk, `src/core/evaluate.ts` (`identifyRowOncePerCheck`, once per row and resource in one check) | — (the hydrator and loop detection share one key) |
| load rows | `src/helpers/hydration/hydrate.ts` (`loadLayer`, sole caller of `loadMany`), `layer.ts`, `declaredLists.ts`, `hydrationRun.ts` | — (the app's `loadMany` is called nowhere else; it is given a deduplicated batch of `where`s sharing the same key columns and `down`, and brings each resource's declared lists with the rows) |

## The lens, in this library's words

The lens is json-rules' own (`docs/LENS.md` there). This library only builds its declaration and
words its refusals:

| Name | What it does |
| --- | --- |
| `spellEveryFollowedRelationChain` | From a resource, spell under `root.relations` every chain of relations hydration follows, never entering the same model twice on one chain; throws past `relationLensLimits`. |
| `lensAnchoredAtResource` | The json-rules lens for one resource (`map:Model`) with a spelled relation tree; the rule form also carries the supplied maps and a bridge to each supplied model the resource is given. |
| `lensesAtRow`, `walkListPath` | The lenses a read is judged in at one row (the resource's, or under a list item what remains of the list's declared `down` paths), and walking a `ListCheck.rel` to-one prefix to its declared list. |
| `lensesBuiltOnceAt` | The lens and the rule lens at one key (a resource, or a landing under an item), built once per map. |
| `countRelationsOneRowHydrates` | The relations one row of a resource hydrates, one kind of each false-polymorphic model counted. |
| `issuesForReadsOutsideLens` | Every path a condition reads that the lens does not hold, as json-rules' gate reports it. |
| `whyPathLeavesLens`, `whyRelationPathCannotBeWalked` | The refusal in this library's words: a list (use the list arm), a relation not loaded, a path outside a declared `down`, a path back to a model. |
| `whyWhereLeavesLensAtRow` | Why an entitlement's `where` leaves the lens at the row it is consulted on, judged once. |
| `isDateTimePathInRuleLens` | Whether a path in a resource's rule lens resolves to a scalar `DateTime` column (used to guard `DateTime` coercion asymmetry on flipped `equals`). |
