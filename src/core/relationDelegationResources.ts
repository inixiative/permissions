import { own } from '@inixiative/field-map';
import { answerOnce } from './freezeThenJudgeOnce';
import { type LensesAtRow, lensesAtListItem, lensesAtRow } from './lens';
import { resolvedSchemaMap } from './resolvedSchemaMap';
import { walkRelationPath, whyResourceIsNoPlaceForARule } from './ruleReads';
import type { ResolvedSchemaMap, SchemaMap } from './schemaMap';
import type { ActionRule } from './types';

const reachedByMap = new WeakMap<object, Map<string, readonly string[]>>();

const visitKeyOf = (at: LensesAtRow, action: string): string =>
  `${at.resource}\u0000${action}\u0000${at.under?.list ?? ''}\u0000${at.under?.prefix.join('.') ?? ''}`;

const delegationResourcesOf = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  actionOrRule?: ActionRule,
): readonly string[] => {
  const reached = new Set<string>([resource]);
  if (whyResourceIsNoPlaceForARule(schemaMap, resource)) return [...reached];

  const visitedActions = new Set<string>();

  const walkAction = (at: LensesAtRow, action: string) => {
    const key = visitKeyOf(at, action);
    if (visitedActions.has(key)) return;
    visitedActions.add(key);
    const actions = own(schemaMap.permissions, at.resource)?.actions;
    walkRule(at, actions ? own(actions, action) : undefined);
  };

  const walkRule = (at: LensesAtRow, rule: ActionRule | undefined) => {
    if (rule === null || rule === undefined || typeof rule === 'boolean') return;
    if (typeof rule === 'string') {
      walkAction(at, rule);
      return;
    }
    if (typeof rule !== 'object') return;
    if ('any' in rule && Array.isArray(rule.any)) {
      for (const arm of rule.any) walkRule(at, arm);
      return;
    }
    if ('all' in rule && Array.isArray(rule.all)) {
      for (const arm of rule.all) walkRule(at, arm);
      return;
    }
    if ('rule' in rule) return;
    if ('arrayOperator' in rule && typeof rule.rel === 'string') {
      if (at.under) return;
      const itemAt = lensesAtListItem(schemaMap, at.resource, rule.rel);
      if (!itemAt) return;
      reached.add(itemAt.resource);
      walkRule(itemAt, rule.condition);
      return;
    }
    if (
      'rel' in rule &&
      'action' in rule &&
      typeof rule.rel === 'string' &&
      typeof rule.action === 'string'
    ) {
      const walked = walkRelationPath(schemaMap, at, rule.rel, '$');
      if ('issues' in walked) return;
      reached.add(walked.landed.resource);
      walkAction(walked.landed, rule.action);
    }
  };

  const rootAt = lensesAtRow(schemaMap, resource);
  if (actionOrRule === undefined) {
    const actions = own(schemaMap.permissions, resource)?.actions;
    if (actions) {
      for (const action of Object.keys(actions)) walkAction(rootAt, action);
    }
  } else {
    walkRule(rootAt, actionOrRule);
  }

  return [...reached];
};

/**
 * Every resource (`map:Model`) reached by relation delegation from `resource` through
 * `schemaMap.permissions` (itself included): follows resource delegations, `{ rel, action }`
 * hops (followed to-one relations and joined bridges), and `{ rel, arrayOperator: 'any', condition }`
 * declared list arms — across both `any` and `all` arms. When `actionOrRule` is given, starts from
 * that action or inline rule; when omitted, walks every action declared on `resource`. Reads the
 * static schema map only (not runtime `additionalRules` or per-row `permissionRules`).
 */
export const relationDelegationResources = (
  schemaMap: SchemaMap,
  resource: string,
  actionOrRule?: ActionRule,
): ReadonlySet<string> => {
  const resolved = resolvedSchemaMap(schemaMap);
  if (actionOrRule === undefined || typeof actionOrRule === 'string') {
    const key =
      actionOrRule === undefined
        ? `${resource}\u0000all`
        : `${resource}\u0000action\u0000${actionOrRule}`;
    const keep =
      Object.isFrozen(resolved.permissions) &&
      (!resolved.declaredBridges || Object.isFrozen(resolved.declaredBridges));
    return new Set(
      answerOnce(
        reachedByMap,
        resolved,
        key,
        () => delegationResourcesOf(resolved, resource, actionOrRule),
        keep,
      ),
    );
  }
  return new Set(delegationResourcesOf(resolved, resource, actionOrRule));
};
