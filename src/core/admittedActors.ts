import {
  ArrayOperator,
  andCondition,
  type Condition,
  listFields,
  orCondition,
  pathSegments,
} from '@inixiative/json-rules';
import { type Algebra, booleanAlgebra } from './algebra';
import { anchorsReachedFrom } from './anchorPath';
import {
  holdsOnSuppliedList,
  identifyRowOncePerCheck,
  type Walk,
  type WalkLeaves,
} from './evaluate';
import { reachableFrom } from './reachableFrom';
import { recordId } from './recordId';
import {
  isSuppliedPath,
  reflectCondition,
  scopeToCurrentElement,
  stripCurrentScope,
} from './reflectCondition';
import type { ResolvedSchemaMap, SchemaMap } from './schemaMap';
import { recordWithSuppliedData, suppliedPathGiven } from './supplied';
import type {
  ActionRule,
  Anchor,
  CheckOptions,
  ListCheck,
  PermixLike,
  Row,
  Subject,
} from './types';
import { makeWalker } from './walker';

/**
 * One direct grant tested on an actor's `permix`:
 * - `id: string` matches an id-keyed grant on `resource:id` OR a resource-wide grant on `resource`.
 * - `id: null` matches a resource-wide grant on `resource` ONLY (never any id-keyed grant).
 */
export type ActorGrant<R extends string = string> = {
  resource: R;
  action: string;
  id: string | null;
};

/**
 * Exact, entitlement-free admission requirement over non-superadmin actors for one hydrated record.
 * - `true`: every actor (matching any supplied rows given in `subject.bridgeData`) is admitted.
 * - `false`: no non-superadmin actor is admitted (statically or via entitlements).
 * - `{ grant }`: an actor whose `permix` holds this grant.
 * - `{ rule }`: a residual `json-rules` `Condition` over supplied models omitted from `bridgeData`.
 * - `{ any }` / `{ all }`: disjunction / conjunction of requirements.
 */
export type ActorRequirement<R extends string = string> =
  | boolean
  | { grant: ActorGrant<R> }
  | { rule: Condition }
  | { any: ActorRequirement<R>[] }
  | { all: ActorRequirement<R>[] };

/**
 * One visited `(resource, record)` whose entitlement rows could admit the asked action: fetch
 * matching entitlement rows where `(resource, action ∈ actions, anchor ∈ anchors)`, map them to
 * their holders, and confirm each holder at the root with `makeRebacCheck`.
 */
export type EntitlementCandidate<R extends string = string> = {
  resource: R;
  record: Row;
  actions: readonly string[];
  anchors: readonly Anchor[];
};

export type AdmittedActors<R extends string = string> = {
  requirement: ActorRequirement<R>;
  entitlementCandidates: readonly EntitlementCandidate<R>[];
};

export type RebacAdmittedActors<R extends string = string> = (
  subject: Subject<R>,
  actionOrRule: ActionRule,
) => AdmittedActors<R>;

const noPermix: PermixLike = {
  check: () => false,
};

const grantKey = <R extends string>({ resource, action, id }: ActorGrant<R>): string =>
  `${resource}\u0000${action}\u0000${id === null ? 'N' : `I:${id}`}`;

const foldRequirement = <R extends string>(
  key: 'any' | 'all',
  branches: Iterable<() => ActorRequirement<R>>,
): ActorRequirement<R> => {
  const absorber = key === 'any';
  const identity = !absorber;
  const combineRules = key === 'any' ? orCondition : andCondition;
  const items: ActorRequirement<R>[] = [];
  const seenGrants = new Set<string>();
  const rules: Condition[] = [];

  const push = (item: ActorRequirement<R>): boolean => {
    if (item === absorber) return true;
    if (item === identity) return false;
    if (typeof item === 'object' && key in item) {
      for (const child of (item as Record<'any' | 'all', ActorRequirement<R>[]>)[key])
        if (push(child)) return true;
      return false;
    }
    if (typeof item === 'object' && 'grant' in item) {
      const id = grantKey(item.grant);
      if (!seenGrants.has(id)) {
        seenGrants.add(id);
        items.push(item);
      }
      return false;
    }
    if (typeof item === 'object' && 'rule' in item) {
      rules.push(item.rule);
      return false;
    }
    items.push(item);
    return false;
  };

  for (const branch of branches) if (push(branch())) return absorber;
  if (rules.length) {
    const combined = combineRules(rules);
    if (combined === absorber) return absorber;
    if (combined !== identity) items.push({ rule: combined });
  }
  if (items.length === 0) return identity;
  if (items.length === 1) return items[0] as ActorRequirement<R>;
  return (key === 'any' ? { any: items } : { all: items }) as ActorRequirement<R>;
};

const requirementAlgebra = <R extends string>(): Algebra<ActorRequirement<R>> => ({
  none: false,
  unit: true,
  any: (branches) => foldRequirement('any', branches),
  all: (branches) => foldRequirement('all', branches),
  through: (_ref, above) => above,
  loop: booleanAlgebra.loop,
});

const fillSupplied = <R extends string, T>(walk: Walk<R, T>, resource: R, record: Row): Row =>
  recordWithSuppliedData(
    walk.schemaMap,
    resource,
    record,
    walk.bridgeData,
    walk.suppliedDictionary(),
  );

const isSuppliedPathGiven = (
  schemaMap: ResolvedSchemaMap,
  bridgeData: Record<string, Row[]> | undefined,
  ref: string,
): boolean => {
  const [head, ...rest] = pathSegments(stripCurrentScope(ref));
  if (!head) return false;
  return suppliedPathGiven(schemaMap, bridgeData, head, rest, true).given;
};

/** Whether every supplied model read by `rule` (the list path and every joined bridge inside `rule.condition`) is given in `bridgeData`. */
const isSuppliedListFullyGiven = (
  schemaMap: ResolvedSchemaMap,
  bridgeData: Record<string, Row[]> | undefined,
  rule: ListCheck,
): boolean => {
  const [head, ...rest] = pathSegments(stripCurrentScope(rule.rel));
  if (!head) return false;
  const listPath = suppliedPathGiven(schemaMap, bridgeData, head, rest, true);
  if (!listPath.given || !listPath.terminalModel) return false;
  const itemModel = listPath.terminalModel;

  const conditionGiven = (child: ActionRule): boolean => {
    if (typeof child === 'boolean' || child === null || typeof child !== 'object') return true;
    if ('rule' in child) {
      return listFields(child.rule).every(
        (fieldPath) =>
          suppliedPathGiven(
            schemaMap,
            bridgeData,
            itemModel,
            pathSegments(stripCurrentScope(fieldPath)),
            false,
          ).given,
      );
    }
    if ('any' in child) return child.any.every(conditionGiven);
    if ('all' in child) return child.all.every(conditionGiven);
    return true;
  };

  return conditionGiven(rule.condition);
};

const suppliedListItemCondition = (
  schemaMap: ResolvedSchemaMap,
  rule: ActionRule,
  path: string,
): Condition => {
  if (typeof rule === 'boolean') return rule;
  if (rule === null || typeof rule !== 'object') return false;
  if ('rule' in rule) {
    return reflectCondition(rule.rule, {
      schemaMap,
      isKnownPath: () => false,
      knownRow: () => ({}),
      path,
    });
  }
  if ('any' in rule)
    return orCondition(
      rule.any.map((child, index) =>
        suppliedListItemCondition(schemaMap, child, `${path}.any[${index}]`),
      ),
    );
  if ('all' in rule)
    return andCondition(
      rule.all.map((child, index) =>
        suppliedListItemCondition(schemaMap, child, `${path}.all[${index}]`),
      ),
    );
  return false;
};

/**
 * Build the reverse reflector over the app's schema map: given a hydrated `subject` (optionally
 * giving a subset of supplied models in `subject.bridgeData`, such as `actor:Clock` or
 * `actor:Acting`) and an `actionOrRule`, returns:
 * - `requirement`: the exact, entitlement-free requirement over non-superadmin actors' `permix`
 *   grants and any supplied models omitted from `bridgeData`;
 * - `entitlementCandidates`: a flat superset of entitlement candidates whose matching rows' holders
 *   should be confirmed at the root with `makeRebacCheck`.
 *
 * Superadmins are excluded by design (add them at the app layer when auditing access). Throws
 * `ReflectionRefusal` when a `{ rule }` cannot be reflected over omitted supplied paths or when a
 * hydrated data cycle yields infinitely many entitlement anchor paths.
 */
export const makeRebacAdmittedActors = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: CheckOptions<R> = {},
): RebacAdmittedActors<R> => {
  const walker = makeWalker(schemaMap, requirementAlgebra<R>(), false, additionalRules);

  return (subject, actionOrRule) => {
    const candidates = new Map<
      string,
      { resource: R; record: Row; actions: Set<string>; anchors: Anchor[] }
    >();

    const isKnown = (walk: Walk<R, ActorRequirement<R>>) => (ref: string) =>
      !isSuppliedPath(walk.schemaMap, ref) ||
      isSuppliedPathGiven(walk.schemaMap, walk.bridgeData, ref);

    const leaves: WalkLeaves<R, ActorRequirement<R>> = {
      grant: (walk, resource, record, action) => ({
        grant: { resource, action, id: recordId(record, walk.idField) ?? null },
      }),

      entitled: (walk, resource, record, action) => {
        const anchors = anchorsReachedFrom(
          walk.schemaMap,
          resource,
          record,
          walk.idField,
          walk.under,
        );
        if (anchors.length === 0) return false;
        const actions = reachableFrom(walk.schemaMap, resource, action);
        const rowKey = identifyRowOncePerCheck(walk, resource, record);
        const anchorsKey = anchors
          .map((anchor) => `${anchor.resource}\u0000${anchor.id}\u0000${anchor.path ?? ''}`)
          .join('\u0001');
        const key = `${resource}\u0000${rowKey}\u0000${anchorsKey}`;
        const existing = candidates.get(key);
        if (existing) {
          for (const implying of actions) existing.actions.add(implying);
        } else {
          candidates.set(key, { resource, record, actions: new Set(actions), anchors });
        }
        return false;
      },

      rule: (walk, resource, record, condition) => {
        let filled: Row | undefined;
        const knownRow = (): Row => {
          filled ??= fillSupplied(walk, resource, record);
          return filled;
        };
        const reflected = reflectCondition(condition, {
          schemaMap: walk.schemaMap,
          isKnownPath: isKnown(walk),
          knownRow,
          path: resource,
          resource,
        });
        return typeof reflected === 'boolean' ? reflected : { rule: reflected };
      },

      suppliedList: (walk, resource, record, rule: ListCheck) => {
        if (isSuppliedListFullyGiven(walk.schemaMap, walk.bridgeData, rule)) {
          return holdsOnSuppliedList(rule, fillSupplied(walk, resource, record));
        }
        const itemCondition = suppliedListItemCondition(
          walk.schemaMap,
          rule.condition,
          `${resource}.${rule.rel}`,
        );
        if (itemCondition === false) return false;
        return {
          rule: {
            field: rule.rel,
            arrayOperator: ArrayOperator.any,
            condition: scopeToCurrentElement(itemCondition),
          } as Condition,
        };
      },
    };

    const requirement = walker(noPermix, subject, actionOrRule, { leaves });
    if (typeof requirement === 'boolean') return { requirement, entitlementCandidates: [] };
    return {
      requirement,
      entitlementCandidates: [...candidates.values()].map(
        ({ resource, record, actions, anchors }) => ({
          resource,
          record,
          actions: [...actions],
          anchors,
        }),
      ),
    };
  };
};
