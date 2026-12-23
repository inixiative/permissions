import { isEqualValue } from '@inixiative/json-rules';
import { actionsEntryHolds } from './actionsEntryHolds';
import { assertAdditionalRulesSource } from './additionalRules';
import { booleanAlgebra } from './algebra';
import { rowsAbove } from './anchorPath';
import { entitlementsForAction } from './entitled';
import { entitlementProblem } from './entitlementProblem';
import { asOwner } from './identity';
import { whyEntitlementWhereLeavesLens } from './lens';
import type { EntitlementEntry } from './permix';
import { resolvedSchemaMap } from './resolvedSchemaMap';
import { resourceDelegationActions } from './resourceDelegationActions';
import type { SchemaMap } from './schemaMap';
import type { AdditionalRules, Anchor, CheckOptions, Entitlement, PermixLike, Row } from './types';
import { makeWalker } from './walker';
import { conjuncts } from './whereConjuncts';

export type CanGrantEntitlement<R extends string = string> = (
  permix: PermixLike,
  entry: EntitlementEntry,
  pseudoRecord: Row,
  additionalRules?: AdditionalRules<R>,
) => boolean;

const sameAnchor = (a: Anchor, b: Anchor) =>
  a.resource === b.resource && a.id === b.id && a.path === b.path;

const narrows = (held: Entitlement, entry: EntitlementEntry) => {
  const granted = conjuncts(entry.where);
  return (
    sameAnchor(held.anchor, entry.anchor) &&
    conjuncts(held.where).every((condition) => granted.some((g) => isEqualValue(condition, g)))
  );
};

/**
 * Build the grant check (README, Granting one). First pass: the writer's table, given no `data`,
 * takes every action `entry` names on `pseudoRecord`, counting an entitlement
 * only on a row above the granted record (`rowsAbove`), marked `grantsBelow`, without a `where`.
 * Failing that, the entry narrows one entitlement the writer holds, and its granter still takes
 * each action on `pseudoRecord` in a walk that counts every `where` as holding. Pass optional
 * per-call `additionalRules` as the 4th argument to scope additional rules to the tenants in play.
 */
export const makeCanGrantEntitlement = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: Pick<CheckOptions<R>, 'additionalRules'> = {},
): CanGrantEntitlement<R> => {
  const check = makeWalker(schemaMap, booleanAlgebra, false, additionalRules);
  const backs = makeWalker(schemaMap, booleanAlgebra, true, additionalRules);

  return (permix, entry, pseudoRecord, callAdditionalRules) => {
    assertAdditionalRulesSource(callAdditionalRules);
    if (
      entitlementProblem(entry) !== null ||
      whyEntitlementWhereLeavesLens(schemaMap, entry.resource, entry.where)
    )
      return false;
    const resource = entry.resource as R;
    const actions = actionsEntryHolds(entry);
    const table = asOwner(permix);
    const above = rowsAbove(resolvedSchemaMap(schemaMap), entry, pseudoRecord);
    const subject = {
      resource,
      record: pseudoRecord,
      ...(callAdditionalRules ? { additionalRules: callAdditionalRules } : {}),
    };
    if (actions.every((action) => check(table, subject, action, { above }))) return true;
    const reached = actions.map((action) => ({
      action,
      delegationActions: resourceDelegationActions(schemaMap, resource, action),
    }));
    const candidates = actions[0]
      ? entitlementsForAction(schemaMap, permix, resource, actions[0])
      : [];
    return candidates.some((held) => {
      const lowers = (up: ReadonlySet<string>) =>
        [...up].some((action) => held.actions[action] === true);
      const owner = asOwner(held.owner);
      const backed = (action: string) => backs(owner, subject, action);
      return (
        narrows(held, entry) &&
        reached.every(
          ({ action, delegationActions }) => lowers(delegationActions) && backed(action),
        )
      );
    });
  };
};
