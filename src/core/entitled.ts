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
import { lensesAtRow, whyEntitlementWhereLeavesLens, whyRelationPathCannotBeWalked } from './lens';
import { entitlementAnchorIndexOf } from './permix';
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

  const anchorReachedAt = (path: string | undefined): ReachedAnchor | null => {
    reachedAnchors ??= new Map();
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

  for (const delegationAction of resourceDelegationActions(walk.schemaMap, resource, action)) {
    const index = entitlementAnchorIndexOf(permix, resource, delegationAction);
    if (index === null) continue;
    if (!index) {
      for (const entry of permix.entitlements?.(resource, delegationAction) ?? []) {
        const reached = anchorReachedAt(entry.anchor.path);
        if (reached?.resource === entry.anchor.resource && reached.id === entry.anchor.id)
          matched.push(entry);
      }
      continue;
    }
    let indices: number[] | undefined;
    let pathsMatched = 0;
    for (const [path, byResource] of index.byPath) {
      const reached = anchorReachedAt(path);
      const entryIndices = reached ? byResource.get(reached.resource)?.get(reached.id) : undefined;
      if (entryIndices === undefined) continue;
      pathsMatched++;
      indices ??= [];
      if (typeof entryIndices === 'number') indices.push(entryIndices);
      else for (const entryIndex of entryIndices) indices.push(entryIndex);
    }
    if (!indices) continue;
    if (pathsMatched > 1) indices.sort((a, b) => a - b);
    for (const entryIndex of indices) matched.push(index.entries[entryIndex] as Entitlement);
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
