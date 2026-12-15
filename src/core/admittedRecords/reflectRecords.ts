import {
  ArrayOperator,
  andCondition,
  type Condition,
  Operator,
  orCondition,
  prefixConditionFields,
} from '@inixiative/json-rules';
import { entitlementsForAction } from '../entitled';
import { permixId } from '../identity';
import { lensesAtListItem } from '../lens';
import { installedPermissions } from '../permix';
import { idField } from '../recordId';
import { fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike } from '../types';
import {
  type AdmittedRecordsReflection,
  consumeBudget,
  exactStringOptions,
  isSingleSegmentName,
  type ReflectionContext,
  type ReflectionPosition,
  RequiresCheck,
  refuse,
  textCost,
} from './context';
import { reflectCondition, requireStringId } from './reflectCondition';
import { reflectDirectGrants } from './reflectGrants';
import { followToOneRelationPath } from './reflectRelations';

const reflectEntitlement = (
  context: ReflectionContext,
  position: ReflectionPosition,
  action: string,
  { anchor, where, owner }: Entitlement,
): Condition => {
  const { path } = position;
  if (anchor.path !== undefined && (typeof anchor.path !== 'string' || !anchor.path))
    return refuse(path, 'invalid entitlement anchor path');
  const end =
    anchor.path === undefined ? position : followToOneRelationPath(context, position, anchor.path);
  if (end.at.resource !== anchor.resource || !anchor.id || typeof anchor.id !== 'string')
    return refuse(path, 'unsupported entitlement anchor');
  consumeBudget(context, position, textCost(anchor.id));
  const field = anchor.path ? `${anchor.path}.${context.idFieldName}` : context.idFieldName;
  const anchorCondition = {
    field,
    operator: Operator.equals,
    value: anchor.id,
    ...exactStringOptions,
  };
  return andCondition([
    anchorCondition,
    where === undefined ? true : reflectCondition(context, position, where),
    reflectNamedAction(
      context,
      { ...position, permix: owner, path: `${path}.owner`, depth: position.depth + 1 },
      action,
    ),
  ]);
};

const reflectActionRule = (
  context: ReflectionContext,
  position: ReflectionPosition,
  rule: ActionRule,
): Condition => {
  consumeBudget(context, position);
  if (rule == null || rule === false) return false;
  if (rule === true) return true;
  const { at, path, depth } = position;
  const next = { ...position, depth: depth + 1 };
  if (typeof rule === 'string')
    return reflectNamedAction(context, { ...next, path: `${path}.${rule}` }, rule);
  if ('arrayOperator' in rule) {
    const item = lensesAtListItem(context.schemaMap, at.resource, rule.rel);
    if (at.under || !isSingleSegmentName(rule.rel) || !item)
      return refuse(path, 'unsupported list');
    const child = reflectActionRule(
      context,
      { ...next, at: item, path: `${path}.${rule.rel}` },
      rule.condition,
    );
    return { field: rule.rel, arrayOperator: ArrayOperator.any, condition: child };
  }
  if ('rel' in rule) {
    const target = followToOneRelationPath(context, position, rule.rel);
    const child = reflectNamedAction(
      context,
      { ...target, path: `${target.path}.${rule.action}` },
      rule.action,
    );
    return andCondition([
      { field: `${rule.rel}.${context.idFieldName}`, operator: Operator.exists },
      prefixConditionFields(child, rule.rel),
    ]);
  }
  if ('rule' in rule) return reflectCondition(context, next, rule.rule);
  if ('any' in rule) {
    consumeBudget(context, position, rule.any.length);
    return orCondition(rule.any.map((child) => reflectActionRule(context, next, child)));
  }
  if ('all' in rule) {
    consumeBudget(context, position, rule.all.length);
    return andCondition(rule.all.map((child) => reflectActionRule(context, next, child)));
  }
  rule satisfies never;
  return false;
};

const reflectNamedAction = (
  context: ReflectionContext,
  position: ReflectionPosition,
  action: string,
): Condition => {
  const { permix, at, path } = position;
  const { resource } = at;
  consumeBudget(context, position, textCost(path));
  const table = installedPermissions(permix);
  if (!table) return refuse(path, 'unknown or unsettled permission table');
  if (table.superadmin) return true;
  if (context.additionalRules || fieldOfResource(context.schemaMap, resource, 'permissionRules'))
    return refuse(path, 'rules depend on the record');
  requireStringId(context, position);
  if (action === 'all' || action === 'any' || action in Object.prototype || action.includes('\0'))
    return refuse(path, 'reserved action');
  const key = `${permixId(permix)}\0${resource}\0${action}`;
  if (context.activeActionKeys.has(key)) return refuse(path, 'recursive action');
  context.activeActionKeys.add(key);
  const schemaRule = context.schemaMap.permissions[resource]?.actions[action] ?? null;
  const entries = entitlementsForAction(context.schemaMap, resource, action, (implying) => {
    const held = table.held(resource, implying);
    consumeBudget(context, position, 1 + held.length);
    return held;
  });
  const condition = orCondition([
    reflectDirectGrants(context, position, action, table.grants),
    reflectActionRule(context, position, schemaRule),
    ...entries.map((entry) => reflectEntitlement(context, position, action, entry)),
  ]);
  context.activeActionKeys.delete(key);
  return condition;
};

/** Reflect which records of a resource a named action admits without inventing a record.
 * Unsupported arms invalidate the whole answer.
 */
export const reflectAdmittedRecords = (
  schemaMap: ResolvedSchemaMap,
  permix: PermixLike,
  resource: string,
  action: string,
  additionalRules: AdditionalRules | undefined,
): AdmittedRecordsReflection => {
  const context: ReflectionContext = {
    schemaMap,
    idFieldName: idField(),
    additionalRules,
    activeActionKeys: new Set(),
    grantIdsByTable: new Map(),
    remainingBudget: 16_384,
  };
  try {
    return {
      kind: 'exact',
      condition: reflectNamedAction(
        context,
        { at: { resource }, permix, path: `${resource}.${action}`, depth: 0 },
        action,
      ),
    };
  } catch (error) {
    if (!(error instanceof RequiresCheck)) throw error;
    return { kind: 'requiresCheck', path: error.path, reason: error.message };
  }
};
