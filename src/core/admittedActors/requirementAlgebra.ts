import { separatedKey } from '@inixiative/field-map';
import { andCondition, type Condition, orCondition } from '@inixiative/json-rules';
import { type Algebra, booleanAlgebra } from '../algebra';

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

export const requirementAlgebra = <R extends string>(): Algebra<ActorRequirement<R>> => ({
  none: false,
  unit: true,
  any: (branches) => foldRequirement('any', branches),
  all: (branches) => foldRequirement('all', branches),
  through: (_ref, above) => above,
  loop: booleanAlgebra.loop,
});
