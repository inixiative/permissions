import { separatedKey } from '@inixiative/field-map';
import {
  andCondition,
  type Condition,
  orCondition,
  simplifyCondition,
} from '@inixiative/json-rules';
import { type Algebra, booleanAlgebra } from '../algebra';
import { canonicalKey } from '../canonicalKey';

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

type KeyCaches = {
  requirements: WeakMap<object, string | null>;
  conditions: WeakMap<object, string | null>;
};

const groupChildrenOf = <R extends string>(
  item: ActorRequirement<R>,
  kind: 'any' | 'all',
): readonly ActorRequirement<R>[] | null =>
  typeof item === 'object' && kind in item
    ? (item as Record<'any' | 'all', ActorRequirement<R>[]>)[kind]
    : null;

const requirementKey = <R extends string>(
  item: ActorRequirement<R>,
  caches: KeyCaches,
): string | null => {
  if (typeof item === 'boolean') return item ? 'B:1' : 'B:0';
  const cached = caches.requirements.get(item);
  if (cached !== undefined) return cached;

  caches.requirements.set(item, null);
  let result: string | null = null;
  if ('grant' in item) {
    result = `G:${grantKey(item.grant)}`;
  } else if ('rule' in item) {
    const ruleKey = canonicalKey(item.rule, caches.conditions);
    result = ruleKey === null ? null : `R:${ruleKey}`;
  } else if ('any' in item || 'all' in item) {
    const kind = 'any' in item ? 'any' : 'all';
    const children = 'any' in item ? item.any : item.all;
    const parts: string[] = [];
    for (const child of children) {
      const childKey = requirementKey(child, caches);
      if (childKey === null) {
        caches.requirements.set(item, null);
        return null;
      }
      parts.push(childKey);
    }
    parts.sort();
    result = JSON.stringify([kind, ...parts]);
  } else {
    caches.requirements.set(item, null);
    return null;
  }
  caches.requirements.set(item, result);
  return result;
};

/** Drop `{ all: [A, B] }` when `A` is already in `any` (and dual for `all`). */
const dropAbsorbed = <R extends string>(
  items: ActorRequirement<R>[],
  opposite: 'any' | 'all',
  seenKeys: ReadonlySet<string>,
  caches: KeyCaches,
): ActorRequirement<R>[] => {
  if (items.length <= 1 || seenKeys.size === 0) return items;
  return items.filter((item) => {
    const children = groupChildrenOf(item, opposite);
    if (!children) return true;
    return !children.some((child) => {
      const key = requirementKey(child, caches);
      return key !== null && seenKeys.has(key);
    });
  });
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
  const caches: KeyCaches = { requirements: new WeakMap(), conditions: new WeakMap() };
  const rules: Condition[] = [];

  const push = (item: ActorRequirement<R>): boolean => {
    if (item === absorber) return true;
    if (item === identity) return false;
    const sameKindChildren = groupChildrenOf(item, kind);
    if (sameKindChildren) {
      for (const child of sameKindChildren) if (push(child)) return true;
      return false;
    }
    if (typeof item === 'object' && 'rule' in item) {
      rules.push(item.rule);
      return false;
    }
    const key = requirementKey(item, caches);
    if (key !== null) {
      if (seenKeys.has(key)) return false;
      seenKeys.add(key);
    }
    items.push(item);
    return false;
  };

  for (const branch of branches) if (push(branch())) return absorber;
  if (rules.length) {
    const combined = simplifyCondition(combineRules(rules));
    if (combined === absorber) return absorber;
    if (combined !== identity) {
      const ruleItem: ActorRequirement<R> = { rule: combined };
      const key = requirementKey(ruleItem, caches);
      if (key !== null) seenKeys.add(key);
      items.push(ruleItem);
    }
  }
  const kept = dropAbsorbed(items, opposite, seenKeys, caches);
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
