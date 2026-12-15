import { own } from '@inixiative/field-map';
import {
  ArrayOperator,
  andCondition,
  type BridgeDictionary,
  type Condition,
  Operator,
  orCondition,
  pathSegments,
  prefixConditionFields,
  readOwnPath,
} from '@inixiative/json-rules';
import { isPlainObject } from 'lodash-es';
import { additionalRuleMapsFor, validatedAdditionalRulesFor } from '../additionalRules';
import { entitlementsForAction } from '../entitled';
import { holdsOnSuppliedRow } from '../evaluate';
import { permixId } from '../identity';
import {
  type LensesAtRow,
  lensesAtListItem,
  lensesAtRow,
  whyEntitlementWhereLeavesLens,
} from '../lens';
import { type ActionState, installedPermissions } from '../permix';
import { idField } from '../recordId';
import { relationOf } from '../relations';
import { fieldOfResource } from '../resourceNames';
import { walkRelationPath } from '../ruleReads';
import type { ResolvedSchemaMap } from '../schemaMap';
import {
  bridgesBetweenSuppliedMaps,
  dictionaryOnceOver,
  recordWithSuppliedData,
  suppliedModelAt,
} from '../supplied';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike, Row } from '../types';
import { ReflectionRefusal } from './errors';
import {
  exactStringOptions,
  hasDottedPath,
  reflectCondition,
  requireStringId,
} from './reflectCondition';

type ReflectionPosition = {
  at: Pick<LensesAtRow, 'resource' | 'under'>;
  permix: PermixLike;
  path: string;
  depth: number;
};

type ReflectionState = {
  schemaMap: ResolvedSchemaMap;
  idFieldName: string;
  additionalRuleSources: readonly (AdditionalRules | undefined)[];
  bridgeData: Record<string, Row[]> | undefined;
  suppliedDictionary: () => BridgeDictionary | undefined;
  suppliedRows: Map<string, Row>;
  activeActions: Set<string>;
  memoizedActions: Map<string, Condition>;
  remainingBudget: number;
};

const consumeBudget = (state: ReflectionState, path: string, depth: number, cost = 1) => {
  state.remainingBudget -= cost;
  if (depth > 64 || state.remainingBudget < 0)
    throw new ReflectionRefusal(path, 'reflection limit exceeded');
};

const suppliedRowAt = (state: ReflectionState, resource: string): Row => {
  let row = state.suppliedRows.get(resource);
  if (!row) {
    row = recordWithSuppliedData(
      state.schemaMap,
      resource,
      {},
      state.bridgeData,
      state.suppliedDictionary(),
    );
    state.suppliedRows.set(resource, row);
  }
  return row;
};

const followToOneRelationPath = (
  state: ReflectionState,
  position: ReflectionPosition,
  relationPath: string,
  options: { enforceKinds: boolean; requireId: boolean; noRevisit?: boolean },
): { position: ReflectionPosition; kindConditions: Condition[] } => {
  let current = position;
  const kindConditions: Condition[] = [];
  const walked: string[] = [];
  const seen = options.noRevisit ? new Set([position.at.resource]) : undefined;
  for (const name of relationPath.split('.')) {
    const { at, path, depth } = current;
    consumeBudget(state, path, depth);
    const relation = relationOf(state.schemaMap, at.resource, name);
    if (!relation) throw new ReflectionRefusal(path, `unsupported relation ${name}`);
    if (seen) {
      if (seen.has(relation.resource))
        throw new ReflectionRefusal(path, `relation ${name} revisits ${relation.resource}`);
      seen.add(relation.resource);
    }
    if (options.enforceKinds && relation.kinds) {
      const prefix = walked.length ? `${walked.join('.')}.` : '';
      kindConditions.push({
        field: `${prefix}${relation.kinds.field}`,
        operator: Operator.in,
        value: [...relation.kinds.values],
        ...exactStringOptions,
      });
    }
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
    walked.push(name);
    current = { ...current, at: landed, path: `${path}.${name}`, depth: depth + 1 };
    if (options.requireId)
      requireStringId(state.schemaMap, current.at.resource, state.idFieldName, current.path);
  }
  return { position: current, kindConditions };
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

const conditionOptions = (
  state: ReflectionState,
  position: ReflectionPosition,
  allowSupplied: boolean,
) => ({
  allowSupplied,
  getSuppliedRow: () => suppliedRowAt(state, position.at.resource),
  resolveRelationTarget: (relationPath: string) =>
    followToOneRelationPath(state, position, relationPath, {
      enforceKinds: false,
      requireId: false,
      noRevisit: true,
    }).position.at.resource,
});

const reflectEntitlement = (
  state: ReflectionState,
  position: ReflectionPosition,
  action: string,
  { anchor, where, owner }: Entitlement,
): Condition => {
  const { path, depth } = position;
  if (anchor.path !== undefined && (typeof anchor.path !== 'string' || !anchor.path))
    throw new ReflectionRefusal(path, 'invalid entitlement anchor path');
  const walked =
    anchor.path === undefined
      ? { position, kindConditions: [] }
      : followToOneRelationPath(state, position, anchor.path, {
          enforceKinds: true,
          requireId: true,
        });
  if (
    walked.position.at.resource !== anchor.resource ||
    !anchor.id ||
    typeof anchor.id !== 'string'
  )
    throw new ReflectionRefusal(path, 'unsupported entitlement anchor');
  if (
    where !== undefined &&
    hasDottedPath(where) &&
    whyEntitlementWhereLeavesLens(state.schemaMap, position.at.resource, where) !== null
  )
    return false;
  const field = anchor.path ? `${anchor.path}.${state.idFieldName}` : state.idFieldName;
  const anchorCondition = {
    field,
    operator: Operator.equals,
    value: anchor.id,
    ...exactStringOptions,
  };
  return andCondition([
    ...walked.kindConditions,
    anchorCondition,
    where === undefined
      ? true
      : reflectCondition(
          state.schemaMap,
          position.at.resource,
          path,
          (cost) => consumeBudget(state, path, depth, cost),
          where,
          conditionOptions(state, position, false),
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
    if (at.under) throw new ReflectionRefusal(path, 'unsupported list');
    const head = pathSegments(rule.rel)[0] ?? '';
    if (suppliedModelAt(state.schemaMap, head)) {
      const items = readOwnPath(suppliedRowAt(state, at.resource), rule.rel);
      return (
        Array.isArray(items) &&
        items.some((item) => isPlainObject(item) && holdsOnSuppliedRow(rule.condition, item))
      );
    }
    const item = lensesAtListItem(state.schemaMap, at.resource, rule.rel);
    if (rule.rel.includes('.') || !item) throw new ReflectionRefusal(path, 'unsupported list');
    const child = reflectActionRule(
      state,
      { ...next, at: item, path: `${path}.${rule.rel}` },
      rule.condition,
    );
    if (child === false) return false;
    return { field: rule.rel, arrayOperator: ArrayOperator.any, condition: child };
  }
  if ('rel' in rule) {
    const { position: target } = followToOneRelationPath(state, position, rule.rel, {
      enforceKinds: false,
      requireId: true,
    });
    const child = reflectNamedAction(
      state,
      { ...target, path: `${target.path}.${rule.action}` },
      rule.action,
    );
    if (child === false) return false;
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
      conditionOptions(state, position, true),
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

const underKey = (under: ReflectionPosition['at']['under']): string =>
  under ? `${under.list}\0${under.prefix.join('.')}` : '';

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
  if (fieldOfResource(state.schemaMap, resource, 'permissionRules'))
    throw new ReflectionRefusal(path, 'rules depend on the record');
  requireStringId(state.schemaMap, resource, state.idFieldName, path);
  if (action === 'all' || action === 'any' || action in Object.prototype)
    throw new ReflectionRefusal(path, 'reserved action');
  const key = `${permixId(permix)}\0${resource}\0${underKey(at.under)}\0${action}`;
  if (state.activeActions.has(key)) throw new ReflectionRefusal(path, 'recursive action');
  const cached = state.memoizedActions.get(key);
  if (cached !== undefined) return cached;
  state.activeActions.add(key);
  try {
    const schemaRule = own(own(state.schemaMap.permissions, resource)?.actions, action) ?? null;
    const extraRules = validatedAdditionalRulesFor(
      state.schemaMap,
      resource,
      action,
      additionalRuleMapsFor(resource, state.additionalRuleSources),
    );
    const entries = entitlementsForAction(state.schemaMap, resource, action, (implying) => {
      const held = table.held(resource, implying);
      consumeBudget(state, path, depth, 1 + held.length);
      return held;
    });
    const condition = orCondition([
      reflectDirectGrants(state, position, action, table.grants),
      reflectActionRule(state, position, schemaRule),
      ...extraRules.map((extra) => reflectActionRule(state, position, extra)),
      ...entries.map((entry) => reflectEntitlement(state, position, action, entry)),
    ]);
    state.memoizedActions.set(key, condition);
    return condition;
  } finally {
    state.activeActions.delete(key);
  }
};

/** Reflect which records of a resource a named action admits without inventing a record.
 * Throws ReflectionRefusal if any reachable arm cannot be reflected.
 */
export const reflectAdmittedRecords = (
  schemaMap: ResolvedSchemaMap,
  permix: PermixLike,
  resource: string,
  action: string,
  additionalRuleSources: readonly (AdditionalRules | undefined)[],
  bridgeData: Record<string, Row[]> | undefined,
): Condition =>
  reflectNamedAction(
    {
      schemaMap,
      idFieldName: idField(),
      additionalRuleSources,
      bridgeData,
      suppliedDictionary: dictionaryOnceOver(bridgesBetweenSuppliedMaps(schemaMap), bridgeData),
      suppliedRows: new Map(),
      activeActions: new Set(),
      memoizedActions: new Map(),
      remainingBudget: 16_384,
    },
    { at: { resource }, permix, path: `${resource}.${action}`, depth: 0 },
    action,
  );
