# How it compares

A tenant wants everyone who can read an organization to have access to one of its documents. The app already knows about the document's `organization` relation and both `read` actions. An authorized editor can save this JSON in that document's `permissionRules` field:

```json
{ "read": { "rel": "organization", "action": "read" } }
```

The app uses `makeRebacCheck` to authorize the edit on the document (for example, its `manage` action), then calls `validateActionRule` before saving the rule. The next check with fresh data follows the document's current organization. Nobody has to edit a YAML file, publish a policy bundle, or redeploy the app. The row rule adds a way to read this document. Removing it leaves every independent way to read the document intact.

**The policy is serializable.** Schema rules, role grants, entitlements, tenant rules, and row rules live as plain JSON in your database (direct `permix` grants in code may still use callbacks, which reflection refuses with `callback_grant`). Several systems below support runtime updates too. The distinction is what a tenant can express in the data itself, down to a validated rule on one record, and what the engine can still reflect into database queries in both directions.

## Four questions from the same rules

| Question | Result for this example |
| --- | --- |
| Can Alice read this document? | [A yes or no](./docs/REFERENCE.md#the-check-engine). If Alice can read its organization, the row rule admits her. |
| Which documents can Alice read? | [A database filter for supported rules](./README.md#querying-what-can-i-read-makerebacadmittedrecords). With the stored rule shapes supplied, the Prisma filter matches this document through its organization. |
| Who can read this document? | [An actor requirement and entitlement candidates](./README.md#querying-who-can-read-this-record-makerebacadmittedactors). If both actions otherwise require grants, a grant to read the document **or** its organization qualifies. The app confirms delegated access on the document and adds superadmins separately. |
| Which entitlements let Alice read it? | [Every chain of entitlement `ref` strings](./README.md#every-path-makerebacpaths) that admitted the action, holder first (`[[]]` for direct grants, `[]` on deny). |

Suppose Alice [grants Bob an entitlement](./docs/REFERENCE.md#granting-one) to read the document. Before saving, `makeCanGrantEntitlement` verifies Alice holds `read` across every stand-in record the anchor and `where` admit. On every later check, if Alice loses `read` on this document, Bob stops being admitted through Alice immediately. If Bob can still read the organization himself, the row rule still admits him.

## Feature comparison

The lookup rows distinguish returning a list of IDs from returning a queryable condition over your own database. The delegation and grant-proof rows compare built-in engine behavior; "Custom" means the cited API leaves that behavior to the application or policy author. "RuBAC" is rule-based access control (storing serializable per-row and tenant rules as data). Repository sizes come from the GitHub `/languages` API (total tracked source bytes, including tests) queried on 2026-12-21; `@inixiative/permissions` production code is 260 KB (6,768 lines) plus 741 KB of tests (772 tests), and its shared companion libraries are `@inixiative/field-map` (176 KB repo / 79 KB prod) and `@inixiative/json-rules` (2.6 MB repo / 902 KB prod).

| Capability | @inixiative/permissions | SpiceDB | OpenFGA | Permify | Cedar / AVP | Oso Cloud | Cerbos | Casbin | CASL | OPA | ZenStack |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Runs in your process, no service | Yes | No, centralized service [S1] | No, server [O1] | No, centralized service [P1] | Cedar yes [C1]; AVP hosted API [C9] | No; service in every model [X1] | Service or sidecar [R1]; in-process ePDP is Hub, commercial [R2] | Yes; server optional [B1] | Yes [L1] | Sidecar, Go library or Wasm [A1][A2] | Yes; it is the ORM [Z3] |
| Decides on your own rows, no second store | Yes (hydrated records, `loadMany` you own) | No, relationship tuples [S2] | No; tuples via Write API [O2] | No; CDC pipeline recommended [P2] | Entities passed per request [C2] | Facts store; dual writes plus reconciliation, or Local Authorization with bindings [X2][X3] | Attributes passed per request [R1] | Policy rows via adapters [B2] | Rules built from your data per request [L2] | Request input [A1] or bundled data [A3] | Yes, inside each query [Z2] |
| Schema-driven batched hydration | Yes (`makeHydrator`, `loadMany`, `prismaIncludeOfDown`) | n/a (tuple store) [S2] | n/a (tuple store) [O2] | n/a (tuple store) [P2] | Caller passes entities [C2] | Synced facts or SQL bindings [X2][X3] | Caller passes attributes [R1] | Adapter loads policy rows [B2] | Caller loads data [L2] | Caller passes input or bundles [A1][A3] | n/a (the filter runs in SQL) [Z2] |
| Rules are JSON | Yes (plain JSON; callback grants optional in code, refused by reflection) | DSL [S3] | JSON model, DSL compiles to it [O3] | DSL [P3] | DSL, JSON format exists [C3] | Polar text [X4] | YAML or JSON [R15] | conf plus rows [B4] | Yes, raw rules [L4] | Rego text; data JSON [A5] | DSL, `@@allow` / `@@deny` in the schema [Z1] |
| Model or policy changed at runtime | Yes | WriteSchema [S3] | New immutable model version [O4] | WriteSchema [P3] | AVP policy API [C10] | Policy API [X4] | Reload drivers, Admin API [R3] | Adapters, watchers [B3] | Yes [L2] | Policy API, bundles [A4] | No; `zen generate` compiles it into the schema [Z2] |
| Tenant writes a rule on one record, validated, can only widen | Yes (`permissionRules`, `additionalRules`, `validateActionRule`) | Caveat params per tuple; logic in schema [S4] | Condition params per tuple; logic in model [O5] | Attribute values per record; logic in schema [P5] | Template-linked policy per record; any Cedar logic incl. forbid [C5][C10] | Fact per record; logic in global policy [X6] | No; pass state as attributes [R8] | Not documented [B5] | Conditions per ability, not stored per record [L1] | Not a named feature [A7] | No; a policy can read the record's columns, logic in schema [Z1] |
| Nested boolean of relation, attribute and actor conditions | Yes, recursive `any`/`all` | Yes, with caveats [S3][S4] | Yes [O3][O5] | Yes [P5] | Yes, `in` hierarchy, no recursion [C4][C15] | Yes [X15] | Yes, CEL; no relations [R5][R6] | One matcher expression [B4] | Matcher-dependent. Prisma supports relation filters and `AND` [L9] | Yes [A5] | Yes [Z2] |
| Relation condition asks the related record's own rule | Yes (`{ rel, action }`) | Arrow traversal on object relations (not on subject permissions) [S3] | Tuple-to-userset [O11] | Yes, relations [P6] | `in` on a passed hierarchy [C2] | Yes, via facts and rules [X6] | No relations [R1] | No [B4] | No [L4] | Written by hand [A5] | `check(relation, 'read')`, to-one only, a cycle is refused [Z1][Z2] |
| Child and junction tables (`down`) | Yes (`@permissions(down)` in `schema.prisma`, `arrayOperator: 'any'`) | Mirror child rows as tuples [S2] | Mirror child rows as tuples [O2] | Mirror child rows as tuples [P2] | Passed entity hierarchy [C2] | Facts on child rows [X6] | No relations [R1] | No [B4] | Prisma relation filters [L9] | Written by hand over input [A5] | Yes, `?[…]` any, `![…]` all, `^[…]` none [Z2] |
| False-polymorphic owners with real FKs | Yes (`PolymorphismRegistry`, `makeKindRules`) | Separate types / unions in schema [S3] | Separate types in model [O3] | Separate types in schema [P6] | Separate entity types [C2] | Separate fact types [X6] | Attributes by hand [R1] | Custom matcher [B4] | Custom conditions [L4] | Written by hand [A5] | `@@delegate` base models [Z4] |
| Cross-source joins (bridges) | Yes (`bridges` + `bridgeData` across field maps) | Sync into tuples [S2] | Sync into tuples [O2] | Sync via CDC [P2] | Caller passes entities [C2] | Sync into facts [X2] | Caller passes attributes [R1] | Custom [B5] | Caller builds rules [L2] | Bundles or request input [A1][A3] | One datasource per schema [Z4] |
| Anchored grants with arbitrary `where` narrowing | Yes (`anchor` + `path` + positive JSON `where` + `delegatedWhere`) | Caveat params per tuple; logic in schema [S4] | Condition params per tuple; logic in model [O5] | Attribute values per tuple; logic in schema [P5] | Custom policy per grant [C4][C5] | Custom facts and rules [X6][X7] | Custom [R5][R8] | Custom [B4] | Ability conditions in memory [L4] | Custom [A5] | Custom [Z1] |
| [Grant-time proof over future records and live grantor re-check](./docs/REFERENCE.md#entitlements) | Yes (`makeCanGrantEntitlement` over `pseudoRecordsOfEntitlement`; live owner re-walk on every check) | Custom [S2][S3] | Custom [O2][O11] | Custom [P5][P6] | Custom [C4][C10] | Custom [X7][X8][X10] | Custom [R8] | Custom [B7] | Custom [L1] | Custom [A5] | Custom [Z1] |
| Entitlement chain traces | Yes (`makeRebacPaths` returns chains of entitlement `ref`s) | Custom [S5] | Custom [O7] | Custom [P7] | Custom [C4] | Explain [X11] | Decision logs [R11] | Custom [B7] | No [L1] | Decision logs [A8] | Custom [Z1] |
| Schema-derived relation lens bounding stored rules | Yes (`validateActionRule`, `validateSchemaMap`, `lensesAtRow`) | Schema validated at write [S3] | Model validated at write [O3] | Schema validated at write [P3] | Policy validator against schema [C6] | Polar tests [X13] | `cerbos compile` against schemas [R12][R14] | Conf parser [B4] | TypeScript types only [L1] | Static type checks [A5] | `zen check` against the schema [Z2] |
| Negation | Positive rules only; narrow with `all` | Exclusion [S3] | `but not` [O3] | `not` [P6] | `forbid`, `unless` [C4] | `not` on one fact [X5] | DENY, `!` [R7] | deny-override [B6] | `cannot` [L4] | `not` [A5] | `@@deny` overrides `@@allow` [Z2] |
| Actor -> records (over full rule surface) | `makeRebacAdmittedRecords` reflects ReBAC + ABAC + RuBAC + anchored entitlements to Prisma/SQL (fail-closed on unsupported rules) | LookupResources over tuples + caveats [S5][S4] | ListObjects over tuples + conditions [O7][O5] | Lookup Entity over tuples + attributes [P7][P5] | Cedar unknown resource [C16]; AVP checks supplied pairs [C11] | `list` or local SQL [X9][X17] | PlanResources and adapters (no relations) [R9][R10] | Implicit permission rows [B8] | Prisma `accessibleBy` (no relation delegation or entitlements) [L7] | Unknown resource, SQL for supported rules [A11] | SQL filter added to every ORM and Kysely query; no recursive relations [Z2] |
| Record -> actors (over full rule surface) | `makeRebacAdmittedActors` returns exact `ActorRequirement` + `entitlementCandidates` over the same engine walk | LookupSubjects over tuples + caveats [S5][S4] | ListUsers over tuples + conditions [O7][O5] | Lookup Subject over tuples + attributes [P10][P5] | Cedar unknown principal [C16]; AVP checks supplied pairs [C11] | Query with a variable actor [X16] | PlanResources takes a known principal [R9] | Go checks candidate users [B13] | `accessibleBy` takes a known ability [L7] | Unknown subject [A11] | Policies filter for one known `auth()` user [Z2] |
| Renaming a relation or action | Rename stored strings; stranded entries grant nothing | Backfill tuples before removing [S6] | Copy tuples to the new name [O9] | Manual backfill, staged rollout [P1] | Re-validate policies by hand [C6] | Bridge rules, fact rewrite [X10] | Stateless; policy files only [R14] | Load-only models [B9] | n/a (in-memory rules) [L4] | Schemaless data [A7] | `zen check` refuses the stale name [Z2] |
| Consistency tokens needed | No protocol token. App supplies fresh data | ZedTokens [S7] | consistency param [O10] | Snap Tokens [P8] | AVP eventually consistent [C14] | Managed sync or local SQL [X2][X3] | n/a [R1] | n/a [B2] | n/a [L2] | Eventually consistent data [A3] | n/a [Z2] |
| Decision or audit log built in | No (`makeRebacPaths` gives attribution; app owns log sink) | Managed product only [S8] | Not documented [O12] | Not documented [P1] | AVP CloudTrail data events, off by default [C12] | Logs and Explain [X11] | Yes [R11] | Configurable logger [B1] | No [L1] | Yes [A8] | None found in the package [Z1] |
| Languages | TypeScript | Go, Node, Python, Java SDKs [S1] | JS, Go, .NET, Python, Java [O12] | Go, Node, Java, Python, PHP, Ruby, .NET [P9] | Rust, Go, Wasm (JS) [C8] | Node, Python, Go, Java, Ruby, .NET [X11] | 8 SDKs [R11] | Many ports [B12] | JS only [L7] | Go, Wasm [A2] | TypeScript [Z3] |
| Tooling, validation, and policy tests | `validateSchemaMap`, `validateActionRule`, `@inixiative/rules-builder`, bun tests; no hosted playground | Playground [S3] | Playground [O3] | Playground [P6] | Validator with proved soundness; SymCC verification [C8] | Polar tests [X13] | `cerbos compile` tests; play.cerbos.dev [R12] | Online editor [B11] | None [L8] | `opa test`, Rego Playground [A10] | `zen check`, `zen studio` [Z2] |
| Repo source size (GitHub `/languages`, 2026-12-21) | 1.0 MB (260 KB prod, 741 KB tests) | 10.1 MB | 5.6 MB | 2.4 MB | 8.5 MB | Closed (archived OSS [X14]) | 2.6 MB | 1.0 MB Go / 459 KB Node | 583 KB | 14.5 MB | Not measured |
| License | MIT | Apache-2.0 [S1] | Apache-2.0 [O12] | AGPL-3.0, was Apache-2.0; acquired by FusionAuth [P9] | Apache-2.0; AVP paid [C8] | Commercial; OSS library archived 2026-10-22 [X14] | PDP Apache-2.0; Hub commercial [R13] | Apache-2.0 [B13] | MIT [L7] | Apache-2.0 [A8] | MIT [Z3] |

## Scope boundaries

Every authorization library draws boundaries to preserve its invariants. These are the boundaries of `@inixiative/permissions`:

- **Your app queries its own actor tables.** Because `@inixiative/permissions` keeps no second user or tuple store, `makeRebacAdmittedActors` returns an `ActorRequirement` and `entitlementCandidates` instead of actor IDs. Your app queries its own user and token tables, confirms candidate holders on the original record with `makeRebacCheck`, and adds superadmins at the app layer.
- **Positive rules only.** Negated operators (`notEquals`, `notIn`, `notExists`, `isEmpty`) and explicit deny-override rules are excluded by design so missing columns and unloaded relations fail closed and write-time grant proofs over stand-in records stay sound for future rows.
- **String-only record IDs and fail-closed reflection limits.** Id-keyed grants match non-empty strings on `permissions.idField`; numeric primary keys match resource-wide grants only and are refused by `makeRebacAdmittedRecords`. Reflection also fails closed (`ReflectionRefusal`) on opaque `PermixLike` instances, callback grants, cross-source joined bridges, recursive relation cycles, and unprovided `rowRuleShapes`.
- **Symbolic targets are records or actors, not actions.** Forward reflection leaves the record symbolic and reverse reflection leaves the actor symbolic; actions are always concrete. Attribution comes from `makeRebacPaths`, and the application owns audit log storage.
- **TypeScript runtime only.** `@inixiative/permissions` runs in-process in TypeScript (Bun or Node) and does not ship a standalone gRPC or HTTP policy daemon.
- **End-to-end lookup cost depends on your database.** Our [benchmarks](./README.md#performance) measure in-memory checks (flat 25.0 µs at 10,000 entitlements). End-to-end list and actor lookup latency depends on your Prisma/SQL indexes and candidate holder batch size.

## Sources

Originally checked 2026-10-31. Updated 2026-12-21 for `v1.4.0` reflection, anchored entitlements, `down` lists, false-polymorphic rules, hydration, relation lenses, and live GitHub `/languages` repository sizes (`inixiative/permissions`, `inixiative/field-map`, `inixiative/json-rules`, `authzed/spicedb`, `openfga/openfga`, `Permify/permify`, `cedar-policy/cedar`, `cerbos/cerbos`, `casbin/casbin`, `casbin/node-casbin`, `stalniy/casl`, `open-policy-agent/opa`).

SpiceDB
- [S1] https://authzed.com/docs/spicedb/getting-started/discovering-spicedb
- [S2] https://authzed.com/docs/spicedb/concepts/relationships
- [S3] https://authzed.com/docs/spicedb/concepts/schema
- [S4] https://authzed.com/docs/spicedb/concepts/caveats
- [S5] https://authzed.com/docs/spicedb/concepts/querying-data
- [S6] https://authzed.com/docs/spicedb/modeling/migrating-schema
- [S7] https://authzed.com/docs/spicedb/concepts/consistency
- [S8] https://authzed.com/docs/authzed/concepts/audit-logging
- [S9] https://authzed.com/blog/google-scale-authorization (blog, not docs)

OpenFGA
- [O1] https://openfga.dev/docs/getting-started/setup-openfga/overview
- [O2] https://openfga.dev/docs/interacting/transactional-writes
- [O3] https://openfga.dev/docs/configuration-language
- [O4] https://openfga.dev/docs/getting-started/immutable-models
- [O5] https://openfga.dev/docs/modeling/conditions
- [O6] https://openfga.dev/docs/modeling/token-claims-contextual-tuples
- [O7] https://openfga.dev/docs/interacting/relationship-queries
- [O8] https://openfga.dev/docs/best-practices/running-in-production
- [O9] https://openfga.dev/docs/modeling/migrating/migrating-relations
- [O10] https://openfga.dev/docs/interacting/consistency
- [O11] https://openfga.dev/docs/modeling/building-blocks/usersets
- [O12] https://openfga.dev/project and https://openfga.dev/docs/adopters/read-ai

Permify (docs now at fusionauth.io after the FusionAuth acquisition)
- [P1] https://fusionauth.io/permify-docs/permify-overview/faqs
- [P2] https://fusionauth.io/permify-docs/integrations/data-sync
- [P3] https://fusionauth.io/permify-docs/api-reference/schema/write-schema
- [P4] https://fusionauth.io/permify-docs/use-cases/multi-tenancy
- [P5] https://fusionauth.io/permify-docs/use-cases/abac
- [P6] https://fusionauth.io/permify-docs/getting-started/modeling
- [P7] https://fusionauth.io/permify-docs/api-reference/permission/lookup-entity
- [P8] https://fusionauth.io/permify-docs/operations/snap-tokens
- [P9] https://raw.githubusercontent.com/Permify/permify/master/README.md and https://raw.githubusercontent.com/Permify/permify/master/LICENSE (GitHub)
- [P10] https://fusionauth.io/permify-docs/api-reference/permission/lookup-subject

Cedar and AWS Verified Permissions
- [C1] https://docs.cedarpolicy.com/
- [C2] https://docs.cedarpolicy.com/auth/authorization.html
- [C3] https://docs.cedarpolicy.com/policies/json-format.html
- [C4] https://docs.cedarpolicy.com/policies/syntax-policy.html
- [C5] https://docs.cedarpolicy.com/policies/templates.html
- [C6] https://docs.cedarpolicy.com/policies/validation.html
- [C7] https://github.com/cedar-policy/cedar/blob/main/cedar-policy/CHANGELOG.md (GitHub)
- [C8] https://github.com/cedar-policy/cedar and https://github.com/cedar-policy/cedar/tree/main/cedar-policy-symcc (GitHub)
- [C9] https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/what-is-avp.html
- [C10] https://docs.aws.amazon.com/verifiedpermissions/latest/apireference/API_CreatePolicy.html
- [C11] https://docs.aws.amazon.com/verifiedpermissions/latest/apireference/API_BatchIsAuthorized.html
- [C12] https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/cloudtrail.html
- [C13] https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/quotas.html
- [C14] https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/identity-sources.html
- [C15] https://docs.cedarpolicy.com/policies/level-validation.html
- [C16] https://docs.rs/cedar-policy/latest/cedar_policy/struct.RequestBuilder.html and https://docs.rs/cedar-policy/latest/cedar_policy/struct.PartialResponse.html

Oso
- [X1] https://www.osohq.com/docs/deploy/deployment-models
- [X2] https://www.osohq.com/docs/develop/facts/sync-facts
- [X3] https://www.osohq.com/docs/develop/facts/local-authorization
- [X4] https://www.osohq.com/docs/reference/api/policy/post-policy
- [X5] https://www.osohq.com/docs/reference/polar/operators
- [X6] https://www.osohq.com/docs/develop/facts/overview
- [X7] https://www.osohq.com/docs/develop/policies/patterns/custom-roles
- [X8] https://www.osohq.com/docs/develop/policies/patterns/impersonation
- [X9] https://www.osohq.com/docs/develop/enforce/list-filtering
- [X10] https://www.osohq.com/docs/develop/facts/update-facts
- [X11] https://www.osohq.com/docs/develop/troubleshooting/explain and https://www.osohq.com/docs/reference/sdks/overview
- [X12] https://www.osohq.com/docs/oso-cloud-overview/oso-cloud-architecture
- [X13] https://www.osohq.com/docs/reference/polar/tests
- [X14] https://github.com/osohq/oso (GitHub; archived 2026-10-22)
- [X15] https://www.osohq.com/docs/reference/polar/resource-blocks
- [X16] https://www.osohq.com/post/announcing-our-new-go-client
- [X17] https://www.osohq.com/post/local-authorization-enhancements-whats-new-and-why-it-matters

Cerbos
- [R1] https://docs.cerbos.dev/cerbos/latest/deployment/
- [R2] https://docs.cerbos.dev/cerbos-hub/deployments-epdp-rules.html
- [R3] https://docs.cerbos.dev/cerbos/latest/configuration/storage
- [R4] https://docs.cerbos.dev/cerbos/latest/policies/scoped_policies
- [R5] https://docs.cerbos.dev/cerbos/latest/policies/conditions
- [R6] https://docs.cerbos.dev/cerbos/latest/policies/derived_roles
- [R7] https://docs.cerbos.dev/cerbos/latest/policies/evaluation
- [R8] https://docs.cerbos.dev/cerbos/latest/policies/best_practices
- [R9] https://docs.cerbos.dev/cerbos/latest/api/
- [R10] https://docs.cerbos.dev/cerbos/latest/recipes/query-plan-adapters
- [R11] https://docs.cerbos.dev/cerbos/latest/configuration/audit and https://docs.cerbos.dev/cerbos/latest/tutorial/09_integrating-cerbos
- [R12] https://docs.cerbos.dev/cerbos/latest/policies/compile
- [R13] https://github.com/cerbos/cerbos (GitHub)
- [R14] https://docs.cerbos.dev/cerbos/latest/policies/schemas
- [R15] https://docs.cerbos.dev/cerbos/latest/policies/authoring_tips.html

Casbin (docs moved to casbin.apache.org)
- [B1] https://casbin.apache.org/docs/service/
- [B2] https://casbin.apache.org/docs/adapters/
- [B3] https://casbin.apache.org/docs/watchers/
- [B4] https://casbin.apache.org/docs/syntax-for-models/
- [B5] https://casbin.apache.org/docs/go-abac-tutorial/
- [B6] https://casbin.apache.org/docs/effector/
- [B7] https://casbin.apache.org/docs/rbac/
- [B8] https://casbin.apache.org/docs/rbac-api/
- [B9] https://casbin.apache.org/docs/model-storage/
- [B10] https://casbin.apache.org/docs/benchmark/
- [B11] https://casbin.apache.org/docs/online-editor/
- [B12] https://casbin.apache.org/docs/supported-models/
- [B13] https://github.com/apache/casbin/blob/master/rbac_api.go

CASL (quotes taken from the markdown that builds casl.js.org; the site is client-rendered)
- [L1] https://casl.js.org/v7/en/guide/intro/
- [L2] https://casl.js.org/v7/en/cookbook/roles-with-persisted-permissions/
- [L3] https://casl.js.org/v7/en/cookbook/cache-rules/
- [L4] https://casl.js.org/v7/en/guide/define-rules/
- [L5] https://casl.js.org/v7/en/guide/conditions-in-depth/
- [L6] https://casl.js.org/v7/en/advanced/ability-to-database-query/
- [L7] https://casl.js.org/v7/en/package/casl-prisma/
- [L8] https://casl.js.org/v7/en/advanced/debugging-testing/
- [L9] https://github.com/stalniy/casl/blob/master/packages/casl-prisma/README.md

OPA
- [A1] https://www.openpolicyagent.org/docs/integration
- [A2] https://www.openpolicyagent.org/docs/wasm
- [A3] https://www.openpolicyagent.org/docs/management-bundles
- [A4] https://www.openpolicyagent.org/docs/rest-api
- [A5] https://www.openpolicyagent.org/docs/policy-language
- [A6] https://www.openpolicyagent.org/docs/errors/rego-recursion-error/rule-name-is-recursive
- [A7] https://www.openpolicyagent.org/docs/philosophy
- [A8] https://www.openpolicyagent.org/docs/management-decision-logs
- [A9] https://www.openpolicyagent.org/docs/policy-performance
- [A10] https://www.openpolicyagent.org/docs/policy-testing
- [A11] https://www.openpolicyagent.org/docs/filtering and https://www.openpolicyagent.org/docs/filtering/fragment

ZenStack (added 2026-12-22 from version 3.10.5 of its npm packages; zenstack.dev was not read)
- [Z1] `plugin.zmodel` in https://www.npmjs.com/package/@zenstackhq/plugin-policy
- [Z2] Run against Postgres 18: `zen check` on a folder tree with owner, member and parent policies, then the same reads through the ORM, the Kysely builder and raw SQL (raw SQL is refused unless `dangerouslyAllowRawSql` is set)
- [Z3] https://github.com/zenstackhq/zenstack
- [Z4] `stdlib.zmodel` and the schema validator in https://www.npmjs.com/package/@zenstackhq/language
