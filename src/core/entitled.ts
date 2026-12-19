import { type Condition, check as checkRule } from '@inixiative/json-rules';
import { anchorAtPath, anchorRowReachedFrom, type ReachedAnchor } from './anchorPath';
import {
  evaluate,
  identifyRowOncePerCheck,
  isNodeOnPath,
  type Visited,
  type Walk,
} from './evaluate';
import { asOwner, permixId } from './identity';
import { lensesAtRow, whyEntitlementWhereLeavesLens, whyRelationPathCannotBeWalked } from './lens';
import { type AnchorSlot, type EntitlementBucketIndex, entitlementBucketIndexOf } from './permix';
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

const pushSlot = (slot: AnchorSlot, out: Entitlement[]): void => {
  if (Array.isArray(slot)) {
    for (let i = 0; i < slot.length; i++) out.push(slot[i] as Entitlement);
  } else {
    out.push(slot);
  }
};

const matchingEntriesInBucket = <R extends string, T>(
  walk: Walk<R, T>,
  resource: R,
  record: Row,
  bucketIndex: EntitlementBucketIndex,
  resolvedAnchors: Map<string, ReachedAnchor | null>,
  out: Entitlement[],
): void => {
  let firstMatch: AnchorSlot | undefined;
  let merged: Entitlement[] | undefined;

  for (const [path, byResource] of bucketIndex.byPath) {
    let reached = resolvedAnchors.get(path);
    if (reached === undefined) {
      reached = anchorAtPath(walk.schemaMap, resource, record, path, walk.idField, walk.under);
      resolvedAnchors.set(path, reached);
    }
    if (reached === null) continue;
    const slot = byResource.get(reached.resource)?.get(reached.id);
    if (!slot) continue;
    if (!firstMatch) {
      firstMatch = slot;
    } else {
      if (!merged) {
        merged = [];
        pushSlot(firstMatch, merged);
      }
      pushSlot(slot, merged);
    }
  }

  if (merged) {
    const { orderByEntry } = bucketIndex;
    if (orderByEntry) {
      merged.sort((left, right) => (orderByEntry.get(left) ?? 0) - (orderByEntry.get(right) ?? 0));
    }
    for (let i = 0; i < merged.length; i++) out.push(merged[i] as Entitlement);
  } else if (firstMatch) {
    pushSlot(firstMatch, out);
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
  let resolvedAnchors: Map<string, ReachedAnchor | null> | undefined;

  for (const delegationAction of resourceDelegationActions(walk.schemaMap, resource, action)) {
    const bucketIndex = entitlementBucketIndexOf(permix, resource, delegationAction);
    if (bucketIndex === null) continue;
    if (bucketIndex !== undefined) {
      resolvedAnchors ??= new Map();
      matchingEntriesInBucket(walk, resource, record, bucketIndex, resolvedAnchors, matched);
      continue;
    }
    const entries = permix.entitlements?.(resource, delegationAction);
    if (!entries?.length) continue;
    const itemLenses = walk.under ? lensesAtRow(walk.schemaMap, resource, walk.under) : undefined;
    for (const entry of entries) {
      if (
        itemLenses &&
        entry.anchor.path &&
        whyRelationPathCannotBeWalked(walk.schemaMap, itemLenses, entry.anchor.path) !== null
      ) {
        continue;
      }
      if (
        anchorRowReachedFrom(walk.schemaMap, resource, record, entry.anchor, true, walk.idField) !==
        undefined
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
