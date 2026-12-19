import { type Condition, check as checkRule } from '@inixiative/json-rules';
import { anchorAtPath, type ReachedAnchor } from './anchorPath';
import {
  evaluate,
  identifyRowOncePerCheck,
  isNodeOnPath,
  type Visited,
  type Walk,
} from './evaluate';
import { asOwner, permixId } from './identity';
import {
  type LensesAtRow,
  lensesAtRow,
  whyEntitlementWhereLeavesLens,
  whyRelationPathCannotBeWalked,
} from './lens';
import { type EntitlementAnchorIndex, entitlementAnchorIndexOf } from './permix';
import { resourceDelegationActions } from './resourceDelegationActions';
import type { SchemaMap } from './schemaMap';
import type { Entitlement, PermixLike, Row } from './types';

const holds = (where: Condition, record: Row): boolean => checkRule(where, record) === true;

/** Every entitlement held on `permix` whose actions grant `action` on `resource` by pure resource delegation, in setup order. */
export const entitlementsForAction = (
  schemaMap: Pick<SchemaMap, 'permissions'>,
  permix: PermixLike,
  resource: string,
  action: string,
): Entitlement[] =>
  [...resourceDelegationActions(schemaMap, resource, action)].flatMap(
    (delegationAction) => permix.entitlements?.(resource, delegationAction) ?? [],
  );

const reachedAnchorAt = <R extends string, T>(
  walk: Walk<R, T>,
  resource: R,
  record: Row,
  path: string | undefined,
  itemLenses: LensesAtRow | undefined,
  reachedAnchors: Map<string | undefined, ReachedAnchor | null>,
): ReachedAnchor | null => {
  const cached = reachedAnchors.get(path);
  if (cached !== undefined) return cached;
  const reached =
    itemLenses &&
    path !== undefined &&
    whyRelationPathCannotBeWalked(walk.schemaMap, itemLenses, path) !== null
      ? null
      : anchorAtPath(walk.schemaMap, resource, record, path, walk.idField);
  reachedAnchors.set(path, reached);
  return reached;
};

const appendMatchingEntitlementsFromBucket = <R extends string, T>(
  walk: Walk<R, T>,
  resource: R,
  record: Row,
  anchorIndex: EntitlementAnchorIndex,
  itemLenses: LensesAtRow | undefined,
  reachedAnchors: Map<string | undefined, ReachedAnchor | null>,
  matched: Entitlement[],
): void => {
  const start = matched.length;
  let matchedPaths = 0;

  for (const [path, byResource] of anchorIndex.byPath) {
    const reached = reachedAnchorAt(walk, resource, record, path, itemLenses, reachedAnchors);
    const entitlements = reached ? byResource.get(reached.resource)?.get(reached.id) : undefined;
    if (!entitlements) continue;
    matchedPaths++;
    if (Array.isArray(entitlements)) {
      for (let i = 0; i < entitlements.length; i++) matched.push(entitlements[i] as Entitlement);
    } else {
      matched.push(entitlements);
    }
  }

  if (matchedPaths > 1) {
    const setupIndexByEntry = anchorIndex.setupIndexByEntry();
    const bySetupOrder = (left: Entitlement, right: Entitlement): number => {
      const leftIndex = setupIndexByEntry.get(left);
      const rightIndex = setupIndexByEntry.get(right);
      if (leftIndex === undefined || rightIndex === undefined) {
        throw new Error('Entitlement anchor index missing setup index for matched entitlement');
      }
      return leftIndex - rightIndex;
    };
    if (start === 0) {
      matched.sort(bySetupOrder);
    } else {
      const sorted = matched.splice(start).sort(bySetupOrder);
      for (let i = 0; i < sorted.length; i++) matched.push(sorted[i] as Entitlement);
    }
  }
};

const matchingEntitlementsForRecord = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  action: string,
): Entitlement[] => {
  const matched: Entitlement[] = [];
  const itemLenses = walk.under ? lensesAtRow(walk.schemaMap, resource, walk.under) : undefined;
  let reachedAnchors: Map<string | undefined, ReachedAnchor | null> | undefined;

  for (const delegationAction of resourceDelegationActions(walk.schemaMap, resource, action)) {
    const anchorIndex = entitlementAnchorIndexOf(permix, resource, delegationAction);
    if (anchorIndex === null) continue;
    if (anchorIndex !== undefined) {
      reachedAnchors ??= new Map();
      appendMatchingEntitlementsFromBucket(
        walk,
        resource,
        record,
        anchorIndex,
        itemLenses,
        reachedAnchors,
        matched,
      );
      continue;
    }
    const entries = permix.entitlements?.(resource, delegationAction);
    if (!entries?.length) continue;
    reachedAnchors ??= new Map();
    for (const entry of entries) {
      const reached = reachedAnchorAt(
        walk,
        resource,
        record,
        entry.anchor.path,
        itemLenses,
        reachedAnchors,
      );
      if (
        reached !== null &&
        reached.resource === entry.anchor.resource &&
        reached.id === entry.anchor.id
      ) {
        matched.push(entry);
      }
    }
  }

  return matched;
};

/**
 * The entitlements that admit `action` on `record`: its path reaches the anchor, its `where` holds
 * inside the lens, and its owner, walked from here, takes the action. In the grant check's first
 * pass one counts only at a row in `above`, marked `grantsBelow`, without a `where`.
 */
export const entitled = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  action: string,
  visited: Visited,
): T => {
  const { above } = walk;
  if (above && !above.has(record)) return walk.algebra.none;
  const matched = matchingEntitlementsForRecord(walk, permix, resource, record, action);
  if (matched.length === 0) return walk.algebra.none;
  return walk.algebra.any(
    matched.map(
      ({ where, owner, ref, grantsBelow }) =>
        () =>
          !isNodeOnPath(
            walk,
            visited,
            `${permixId(owner)}:${identifyRowOncePerCheck(walk, resource, record)}:${resource}:${action}`,
          ) &&
          (above
            ? grantsBelow === true && where === undefined
            : where === undefined ||
              (whyEntitlementWhereLeavesLens(walk.schemaMap, resource, where) === null &&
                (walk.ignoreWheres || holds(where, record))))
            ? walk.algebra.through(
                ref,
                evaluate(walk, asOwner(owner), resource, record, action, visited),
              )
            : walk.algebra.none,
    ),
  );
};
