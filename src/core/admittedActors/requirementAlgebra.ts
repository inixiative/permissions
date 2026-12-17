import { separatedKey } from '@inixiative/field-map';
import { andCondition, type Condition, orCondition } from '@inixiative/json-rules';
import { type Algebra, booleanAlgebra } from '../algebra';
import { losslessValueKey } from '../losslessValueKey';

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

const grantKey = <R extends string>({ resource, action, id }: ActorGrant<R>): string =>
  separatedKey(resource, action, id === null ? 'N' : `I:${id}`);

const requirementKey = <R extends string>(
  item: ActorRequirement<R>,
  cache: WeakMap<object, string | null>,
  conditionKeyCache: WeakMap<object, string | null>,
): string | null => {
  if (typeof item === 'boolean') return item ? 'B:1' : 'B:0';
  const cached = cache.get(item);
  if (cached !== undefined) return cached;
  let result: string | null;
  if ('grant' in item) {
    result = `G:${grantKey(item.grant)}`;
  } else if ('rule' in item) {
    const ruleKey = losslessValueKey(item.rule, conditionKeyCache);
    result = ruleKey === null ? null : `R:${ruleKey}`;
  } else {
    const kind = 'any' in item ? 'any' : 'all';
    const children = (item as Record<'any' | 'all', ActorRequirement<R>[]>)[kind];
    const parts: string[] = [];
    let ok = true;
    for (const child of children) {
      const childKey = requirementKey(child, cache, conditionKeyCache);
      if (childKey === null) {
        ok = false;
        break;
      }
      parts.push(childKey);
    }
    if (ok) {
      parts.sort();
      result = JSON.stringify([kind, ...parts]);
    } else {
      result = null;
    }
  }
  cache.set(item, result);
  return result;
};

const foldRequirement = <R extends string>(
  kind: 'any' | 'all',
  branches: Iterable<() => ActorRequirement<R>>,
): ActorRequirement<R> => {
  const absorber = kind === 'any';
  const identity = !absorber;
  const opposite = kind === 'any' ? 'all' : 'any';
  const combineRules = kind === 'any' ? orCondition : andCondition;
  const items: ActorRequirement<R>[] = [];
  const seenKeys = new Set<string>();
  const keyCache = new WeakMap<object, string | null>();
  const conditionKeyCache = new WeakMap<object, string | null>();
  const rules: Condition[] = [];

  const push = (item: ActorRequirement<R>): boolean => {
    if (item === absorber) return true;
    if (item === identity) return false;
    if (typeof item === 'object' && kind in item) {
      for (const child of (item as Record<'any' | 'all', ActorRequirement<R>[]>)[kind])
        if (push(child)) return true;
      return false;
    }
    if (typeof item === 'object' && 'rule' in item) {
      rules.push(item.rule);
      return false;
    }
    const key = requirementKey(item, keyCache, conditionKeyCache);
    if (key !== null) {
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
    }
    items.push(item);
    return false;
  };

  for (const branch of branches) if (push(branch())) return absorber;
  if (rules.length) {
    const combined = combineRules(rules);
    if (combined === absorber) return absorber;
    if (combined !== identity) {
      const ruleItem: ActorRequirement<R> = { rule: combined };
      const key = requirementKey(ruleItem, keyCache, conditionKeyCache);
      if (key !== null) seenKeys.add(key);
      items.push(ruleItem);
    }
  }
  // Boolean absorption: drop `{ all: [A, B] }` when `A` is already in `any` (and dual for `all`).
  const kept =
    items.length > 1 && seenKeys.size > 0
      ? items.filter((item) => {
          if (typeof item !== 'object' || !(opposite in item)) return true;
          const children = (item as Record<'any' | 'all', ActorRequirement<R>[]>)[opposite];
          for (const child of children) {
            const key = requirementKey(child, keyCache, conditionKeyCache);
            if (key !== null && seenKeys.has(key)) return false;
          }
          return true;
        })
      : items;
  if (kept.length === 0) return identity;
  if (kept.length === 1) return kept[0] as ActorRequirement<R>;
  return (kind === 'any' ? { any: kept } : { all: kept }) as ActorRequirement<R>;
};

export const requirementAlgebra = <R extends string>(): Algebra<ActorRequirement<R>> => ({
  none: false,
  unit: true,
  any: (branches) => foldRequirement('any', branches),
  all: (branches) => foldRequirement('all', branches),
  through: (_ref, above) => above,
  loop: booleanAlgebra.loop,
});
