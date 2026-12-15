import type { Condition, Row } from '@inixiative/json-rules';

export type { Row };

export type RelationCheck = { rel: string; action: string }; // walk a relation, then check `action`
/**
 * Cross a declared list relation (optionally after a followed to-one prefix, e.g.
 * `artifact.artifactEffectivePermissions`): passes when `condition` passes on some item, judged on
 * the item as its own resource (with lexical `$$.` reads on the outer record). Named after
 * json-rules' array condition (`{ field, arrayOperator, condition }`); `any` is the only operator,
 * since every other one holds on a list with no rows.
 */
export type ListCheck = { rel: string; arrayOperator: 'any'; condition: ActionRule };
/** ABAC (json-rules) over the record, and the supplied rows the check's `bridgeData` gives (`actor:User.id`). */
export type RuleCheck = { rule: Condition };

/** The serializable permission algebra: rebac (`rel`) + abac (`rule`) + rbac (`string` delegation). */
export type ActionRule =
  | string // delegate to another action on the same resource
  | RelationCheck
  | ListCheck
  | RuleCheck
  | { any: ActionRule[] } // OR
  | { all: ActionRule[] } // AND
  | boolean // terminal allow (`true`) / deny (`false`)
  | null; // terminal deny (equivalent to `false`)

/** One resource's permission entry: `actions: { name → ActionRule }`. */
export type ResourcePermission = { actions: Record<string, ActionRule> };

/**
 * What the check evaluates against: the `record`, its (map-qualified) `resource`, optional
 * `bridgeData` — the rows of every bridge per `map:Model`, the shape json-rules' `indexBridges`
 * takes (a joined bridge's far rows and each supplied model's one row, e.g. `actor:User`) — and
 * optional per-call `additionalRules` scoped to the tenants in play.
 */
export type Subject<R extends string = string> = {
  resource: R;
  record: Row;
  bridgeData?: Record<string, Row[]>;
  additionalRules?: AdditionalRules<R>;
};

/**
 * The record an entitlement acts from, and the relation path that reaches it from the entitled
 * record (`'space.organization'`). A record anchored at itself has no path.
 */
export type Anchor = { resource: string; id: string; path?: string };

/**
 * Declarative additional rules keyed by resource and action — the same shape as
 * `schemaMap.permissions[resource].actions`. ORed additively with the schema rule across `check`,
 * `paths`, `canGrantEntitlement`, `admittedRecords`, and `admittedActors`, and validated identically to stored rules.
 * Pass per call on `subject.additionalRules` to scope to the tenants in play, or on `CheckOptions`
 * for factory-wide rules.
 */
export type AdditionalRules<R extends string = string> = Partial<
  Record<R, Record<string, ActionRule>>
>;

export type CheckOptions<R extends string = string> = {
  additionalRules?: AdditionalRules<R>;
};

/**
 * An installed entitlement, as the engine reads it back: it applies to a record only when the
 * record's hydrated `anchor.path` reaches the anchor, `where` holds, and the `owner` (the table of whoever granted
 * it) still allows the action on that record through the normal walk.
 */
export type Entitlement = {
  anchor: Anchor;
  where?: Condition;
  /** The app's id for the row it came from, reported by `paths`. */
  ref?: string;
  /** The grant check's first pass may count it on a record above the granted one. */
  grantsBelow?: true;
  actions: Record<string, boolean | undefined>;
  owner: PermixLike;
};

/** The slice of the permix wrapper the rebac check engine consumes. */
export type PermixLike = {
  check: (resource: string, action: string, id?: string, data?: unknown) => boolean;
  isSuperadmin?: () => boolean;
  entitlements?: (resource: string, action: string) => Entitlement[];
};
