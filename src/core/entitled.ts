import { type Condition, check as checkRule } from '@inixiative/json-rules';
import { anchorRowReachedFrom } from './anchorPath';
import {
  evaluate,
  identifyRowOncePerCheck,
  isNodeOnPath,
  type Visited,
  type Walk,
} from './evaluate';
import { asOwner, permixId } from './identity';
import { lensesAtRow, whyEntitlementWhereLeavesLens, whyRelationPathCannotBeWalked } from './lens';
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
  const held = entitlementsForAction(walk.schemaMap, permix, resource, action);
  return walk.algebra.any(
    held.map(
      ({ anchor, where, owner, ref, grantsBelow }) =>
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
                (walk.ignoreWheres || holds(where, record)))) &&
          (!walk.under ||
            !anchor.path ||
            whyRelationPathCannotBeWalked(
              walk.schemaMap,
              lensesAtRow(walk.schemaMap, resource, walk.under),
              anchor.path,
            ) === null) &&
          anchorRowReachedFrom(walk.schemaMap, resource, record, anchor, true, walk.idField) !==
            undefined
            ? walk.algebra.through(
                ref,
                evaluate(walk, asOwner(owner), resource, record, action, visited),
              )
            : walk.algebra.none,
    ),
  );
};
