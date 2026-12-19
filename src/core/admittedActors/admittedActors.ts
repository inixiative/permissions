import { separatedKey } from '@inixiative/field-map';
import { simplifyCondition } from '@inixiative/json-rules';
import { anchorsReachedFrom } from '../anchorPath';
import {
  holdsOnSuppliedList,
  identifyRowOncePerCheck,
  type Walk,
  type WalkLeaves,
} from '../evaluate';
import { recordId } from '../recordId';
import { isSuppliedPath, reflectCondition } from '../reflectCondition';
import { resourceDelegationActions } from '../resourceDelegationActions';
import type { SchemaMap } from '../schemaMap';
import { isSuppliedPathGiven, recordWithSuppliedData } from '../supplied';
import type {
  ActionRule,
  Anchor,
  CheckOptions,
  ListCheck,
  PermixLike,
  Row,
  Subject,
} from '../types';
import { makeWalker } from '../walker';
import { reflectSuppliedList } from './reflectSuppliedList';
import { type ActorRequirement, requirementAlgebra } from './requirementAlgebra';

export type { ActorGrant, ActorRequirement } from './requirementAlgebra';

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

const fillSupplied = <R extends string, T>(walk: Walk<R, T>, resource: R, record: Row): Row =>
  recordWithSuppliedData(
    walk.schemaMap,
    resource,
    record,
    walk.bridgeData,
    walk.suppliedDictionary(),
  );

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
    const anchorsByRow = new WeakMap<Row, Map<string, Anchor[]>>();

    const anchorsFor = (walk: Walk<R, ActorRequirement<R>>, resource: R, record: Row): Anchor[] => {
      let byScope = anchorsByRow.get(record);
      if (!byScope) {
        byScope = new Map();
        anchorsByRow.set(record, byScope);
      }
      const scopeKey = separatedKey(resource, walk.under?.list, walk.under?.prefix.join('.'));
      const cached = byScope.get(scopeKey);
      if (cached) return cached;
      const computed = anchorsReachedFrom(
        walk.schemaMap,
        resource,
        record,
        walk.idField,
        walk.under,
      );
      byScope.set(scopeKey, computed);
      return computed;
    };

    const isKnown = (walk: Walk<R, ActorRequirement<R>>) => (ref: string) =>
      !isSuppliedPath(walk.schemaMap, ref) ||
      isSuppliedPathGiven(walk.schemaMap, walk.bridgeData, ref);

    const leaves: WalkLeaves<R, ActorRequirement<R>> = {
      grant: (walk, resource, record, action) => ({
        grant: { resource, action, id: recordId(record, walk.idField) ?? null },
      }),

      entitled: (walk, resource, record, action) => {
        const anchors = anchorsFor(walk, resource, record);
        if (anchors.length === 0) return false;
        const actions = resourceDelegationActions(walk.schemaMap, resource, action);
        const rowKey = identifyRowOncePerCheck(walk, resource, record);
        const anchorsKey = JSON.stringify(
          anchors.map((anchor) => [anchor.resource, anchor.id, anchor.path ?? '']),
        );
        const key = separatedKey(resource, rowKey, anchorsKey);
        const existing = candidates.get(key);
        if (existing) {
          for (const delegationAction of actions) existing.actions.add(delegationAction);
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
        const reflected = simplifyCondition(
          reflectCondition(condition, {
            schemaMap: walk.schemaMap,
            isKnownPath: isKnown(walk),
            knownRow,
            path: resource,
            resource,
          }),
        );
        return typeof reflected === 'boolean' ? reflected : { rule: reflected };
      },

      suppliedList: (walk, resource, record, rule: ListCheck) => {
        const reflected = reflectSuppliedList(walk.schemaMap, walk.bridgeData, resource, rule);
        return reflected === 'given'
          ? holdsOnSuppliedList(rule, fillSupplied(walk, resource, record))
          : reflected;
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
