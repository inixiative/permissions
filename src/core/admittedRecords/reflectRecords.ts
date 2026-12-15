import { own } from '@inixiative/field-map';
import {
  ArrayOperator,
  andCondition,
  type Condition,
  Operator,
  orCondition,
  prefixConditionFields,
} from '@inixiative/json-rules';
import { entitlementsForAction } from '../entitled';
import { type LensesAtRow, lensesAtListItem, lensesAtRow } from '../lens';
import { type ActionState, installedPermissions } from '../permix';
import { idField } from '../recordId';
import { relationOf } from '../relations';
import { fieldOfResource } from '../resourceNames';
import { walkRelationPath } from '../ruleReads';
import type { ResolvedSchemaMap } from '../schemaMap';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike } from '../types';
import { ReflectionRefusal } from './errors';
import { exactStringOptions, reflectCondition, requireStringId } from './reflectCondition';

type ReflectionPosition = {
  at: Pick<LensesAtRow, 'resource' | 'under'>;
  permix: PermixLike;
  path: string;
  depth: number;
};

type ReflectionState = {
  schemaMap: ResolvedSchemaMap;
  idFieldName: string;
  additionalRules: AdditionalRules | undefined;
  remainingBudget: number;
};

const consumeBudget = (state: ReflectionState, path: string, depth: number, cost = 1) => {
  state.remainingBudget -= cost;
  if (depth > 64 || state.remainingBudget < 0)
    throw new ReflectionRefusal(path, 'reflection limit exceeded');
};

const followToOneRelationPath = (
  state: ReflectionState,
  position: ReflectionPosition,
  relationPath: string,
): ReflectionPosition => {
  let current = position;
  for (const name of relationPath.split('.')) {
    const { at, path, depth } = current;
    consumeBudget(state, path, depth);
    const relation = relationOf(state.schemaMap, at.resource, name);
    if (!relation || relation.kinds)
      throw new ReflectionRefusal(path, `unsupported relation ${name}`);
    let landed: ReflectionPosition['at'] = { resource: relation.resource };
    // why: at root, relationOf already enforces followed to-one hops without expanding unrelated deep trees.
    if (at.under) {
      const next = walkRelationPath(
        state.schemaMap,
        lensesAtRow(state.schemaMap, at.resource, at.under),
        name,
        path,
      );
      if ('issues' in next) throw new ReflectionRefusal(path, `relation ${name} outside the lens`);
      landed = next.landed;
    }
    current = { ...current, at: landed, path: `${path}.${name}`, depth: depth + 1 };
    requireStringId(state.schemaMap, current.at.resource, state.idFieldName, current.path);
  }
  return current;
};

const reflectDirectGrants = (
  state: ReflectionState,
  position: ReflectionPosition,
  action: string,
  table: Record<string, ActionState>,
): Condition => {
  const {
    permix,
    at: { resource },
    path,
    depth,
  } = position;
  const prefix = `${resource}:`;
  const ids: string[] = [];
  for (const key of Object.keys(table)) {
    if (key !== resource && !key.startsWith(prefix)) continue;
    consumeBudget(state, path, depth);
    const actions = table[key];
    for (const actionKey of Object.keys(actions)) {
      if (typeof actions[actionKey] !== 'boolean')
        throw new ReflectionRefusal(path, 'dynamic grant');
    }
    if (key === prefix) throw new ReflectionRefusal(path, 'empty grant key');
    if (key.startsWith(prefix)) ids.push(key.slice(prefix.length));
  }
  if (permix.check(resource, action)) return true;
  const admitted = ids.filter((id) => permix.check(resource, action, id));
  return (
    admitted.length > 0 && {
      field: state.idFieldName,
      operator: Operator.in,
      value: admitted,
      ...exactStringOptions,
    }
  );
};

const reflectEntitlement = (
  state: ReflectionState,
  position: ReflectionPosition,
  action: string,
  { anchor, where, owner }: Entitlement,
): Condition => {
  const { path, depth } = position;
  if (anchor.path !== undefined && (typeof anchor.path !== 'string' || !anchor.path))
    throw new ReflectionRefusal(path, 'invalid entitlement anchor path');
  const end =
    anchor.path === undefined ? position : followToOneRelationPath(state, position, anchor.path);
  if (end.at.resource !== anchor.resource || !anchor.id || typeof anchor.id !== 'string')
    throw new ReflectionRefusal(path, 'unsupported entitlement anchor');
  const field = anchor.path ? `${anchor.path}.${state.idFieldName}` : state.idFieldName;
  const anchorCondition = {
    field,
    operator: Operator.equals,
    value: anchor.id,
    ...exactStringOptions,
  };
  return andCondition([
    anchorCondition,
    where === undefined
      ? true
      : reflectCondition(
          state.schemaMap,
          position.at.resource,
          path,
          (cost) => consumeBudget(state, path, depth, cost),
          where,
        ),
    reflectNamedAction(
      state,
      { ...position, permix: owner, path: `${path}.owner`, depth: depth + 1 },
      action,
    ),
  ]);
};

const reflectActionRule = (
  state: ReflectionState,
  position: ReflectionPosition,
  rule: ActionRule,
): Condition => {
  const { at, path, depth } = position;
  consumeBudget(state, path, depth);
  if (rule == null || rule === false) return false;
  if (rule === true) return true;
  const next = { ...position, depth: depth + 1 };
  if (typeof rule === 'string')
    return reflectNamedAction(state, { ...next, path: `${path}.${rule}` }, rule);
  if ('arrayOperator' in rule) {
    const item = lensesAtListItem(state.schemaMap, at.resource, rule.rel);
    if (at.under || rule.rel.includes('.') || !item)
      throw new ReflectionRefusal(path, 'unsupported list');
    const child = reflectActionRule(
      state,
      { ...next, at: item, path: `${path}.${rule.rel}` },
      rule.condition,
    );
    return { field: rule.rel, arrayOperator: ArrayOperator.any, condition: child };
  }
  if ('rel' in rule) {
    const target = followToOneRelationPath(state, position, rule.rel);
    const child = reflectNamedAction(
      state,
      { ...target, path: `${target.path}.${rule.action}` },
      rule.action,
    );
    return andCondition([
      { field: `${rule.rel}.${state.idFieldName}`, operator: Operator.exists },
      prefixConditionFields(child, rule.rel),
    ]);
  }
  if ('rule' in rule)
    return reflectCondition(
      state.schemaMap,
      at.resource,
      path,
      (cost) => consumeBudget(state, path, depth + 1, cost),
      rule.rule,
    );
  if ('any' in rule) {
    consumeBudget(state, path, depth, rule.any.length);
    return orCondition(rule.any.map((child) => reflectActionRule(state, next, child)));
  }
  if ('all' in rule) {
    consumeBudget(state, path, depth, rule.all.length);
    return andCondition(rule.all.map((child) => reflectActionRule(state, next, child)));
  }
  rule satisfies never;
  return false;
};

const reflectNamedAction = (
  state: ReflectionState,
  position: ReflectionPosition,
  action: string,
): Condition => {
  const { permix, at, path, depth } = position;
  const { resource } = at;
  consumeBudget(state, path, depth);
  const table = installedPermissions(permix);
  if (!table) throw new ReflectionRefusal(path, 'unknown or unsettled permission table');
  if (table.superadmin) return true;
  if (state.additionalRules || fieldOfResource(state.schemaMap, resource, 'permissionRules'))
    throw new ReflectionRefusal(path, 'rules depend on the record');
  requireStringId(state.schemaMap, resource, state.idFieldName, path);
  if (action === 'all' || action === 'any' || action in Object.prototype)
    throw new ReflectionRefusal(path, 'reserved action');
  const schemaRule = own(own(state.schemaMap.permissions, resource)?.actions, action) ?? null;
  const entries = entitlementsForAction(state.schemaMap, resource, action, (implying) => {
    const held = table.held(resource, implying);
    consumeBudget(state, path, depth, 1 + held.length);
    return held;
  });
  return orCondition([
    reflectDirectGrants(state, position, action, table.grants),
    reflectActionRule(state, position, schemaRule),
    ...entries.map((entry) => reflectEntitlement(state, position, action, entry)),
  ]);
};

/** Reflect which records of a resource a named action admits without inventing a record.
 * Throws ReflectionRefusal if any reachable arm cannot be reflected.
 */
export const reflectAdmittedRecords = (
  schemaMap: ResolvedSchemaMap,
  permix: PermixLike,
  resource: string,
  action: string,
  additionalRules: AdditionalRules | undefined,
): Condition =>
  reflectNamedAction(
    {
      schemaMap,
      idFieldName: idField(),
      additionalRules,
      remainingBudget: 16_384,
    },
    { at: { resource }, permix, path: `${resource}.${action}`, depth: 0 },
    action,
  );
