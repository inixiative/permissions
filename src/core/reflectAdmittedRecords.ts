import { isScalarField } from '@inixiative/field-map';
import {
  ArrayOperator,
  andCondition,
  type Condition,
  ConditionShape,
  conditionShape,
  mapCondition,
  Operator,
  orCondition,
  prefixConditionFields,
} from '@inixiative/json-rules';
import { entitlementsForAction } from './entitled';
import { permixId } from './identity';
import { type LensesAtRow, lensesAtListItem, lensesAtRow } from './lens';
import { dottedPath, skipsHydration } from './permissionsAnnotation';
import { type ActionState, installedPermissions } from './permix';
import { idField } from './recordId';
import { relationOf } from './relations';
import { fieldOfResource } from './resourceNames';
import { walkRelationPath } from './ruleReads';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike } from './types';

/** Exact for the current snapshot of fully hydrated records of the declared schema map. */
export type AdmittedRecordsReflection =
  | { kind: 'exact'; condition: Condition }
  | { kind: 'requiresCheck'; path: string; reason: string };

class RequiresCheck extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(reason);
  }
}

const refuse = (path: string, reason: string): never => {
  throw new RequiresCheck(path, reason);
};

const exactStringOptions = { caseInsensitive: false, fuzzy: false } as const;
const isSingleSegmentName = (name: string) =>
  dottedPath.test(name) && !name.includes('.') && !(name in Object.prototype);

const LITERAL_FIELD_KEYS = new Set([
  'field',
  'operator',
  'value',
  'error',
  'caseInsensitive',
  'fuzzy',
]);

const hasOnlyAllowedDataProperties = (
  object: object,
  isAllowedKey: (key: string) => boolean,
): boolean => {
  if (Object.getOwnPropertySymbols(object).length > 0) return false;
  for (const key of Object.getOwnPropertyNames(object)) {
    if (!isAllowedKey(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor || !('value' in descriptor)) return false;
  }
  return true;
};

type ReflectionPosition = {
  at: Pick<LensesAtRow, 'resource' | 'under'>;
  permix: PermixLike;
  path: string;
  depth: number;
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
  const id = idField();
  const activeActionKeys = new Set<string>();
  let remainingBudget = 16_384;
  const consumeBudget = ({ path, depth }: ReflectionPosition, cost = 1) => {
    remainingBudget -= cost;
    if (depth > 64 || remainingBudget < 0) refuse(path, 'reflection limit exceeded');
  };

  const textCost = (text: string) => 1 + Math.floor(text.length / 64);

  const requiredScalarTypeOfColumn = (position: ReflectionPosition, name: string) => {
    consumeBudget(position, textCost(name));
    const { at, path } = position;
    const field = fieldOfResource(schemaMap, at.resource, name);
    if (
      !isSingleSegmentName(name) ||
      !field ||
      !isScalarField(field) ||
      !field.isRequired ||
      field.isList !== false ||
      skipsHydration(field)
    )
      return refuse(path, `expected a required scalar column for ${name}`);
    return field.type;
  };

  const requireStringId = (position: ReflectionPosition) => {
    if (requiredScalarTypeOfColumn(position, id) !== 'String')
      refuse(position.path, 'grants require a string key');
  };

  const reflectCondition = (position: ReflectionPosition, condition: Condition): Condition => {
    if (typeof condition === 'boolean') {
      consumeBudget(position);
      return condition;
    }
    if (!conditionShape(condition)) return refuse(position.path, 'expected a literal comparison');
    let depth = position.depth;
    return mapCondition(condition, {
      rewrite: (node, _scope, original) => {
        const here = { ...position, depth };
        consumeBudget(here);
        const shape = conditionShape(node);
        if (shape === ConditionShape.all || shape === ConditionShape.any) {
          if (!hasOnlyAllowedDataProperties(original, (key) => key === shape || key === 'error'))
            return refuse(here.path, 'unsupported rule metadata');
          if ('error' in original && typeof original.error !== 'string')
            return refuse(here.path, 'unsupported rule metadata');
          const arms = shape === ConditionShape.all ? node.all : node.any;
          if (!Array.isArray(arms)) return refuse(here.path, 'unsupported rule metadata');
          consumeBudget(here, arms.length);
          for (let i = 0; i < arms.length; i++) {
            const descriptor = Object.getOwnPropertyDescriptor(arms, i);
            if (!descriptor || !('value' in descriptor))
              return refuse(here.path, 'expected a literal comparison');
            const arm = descriptor.value;
            if (typeof arm === 'boolean') consumeBudget({ ...position, depth: depth + 1 });
            else if (!conditionShape(arm))
              return refuse(here.path, 'expected a literal comparison');
          }
          depth++;
          return node;
        }
        if (shape !== ConditionShape.field)
          return refuse(here.path, 'expected a literal comparison');
        if (!hasOnlyAllowedDataProperties(original, (key) => LITERAL_FIELD_KEYS.has(key)))
          return refuse(here.path, 'unsupported comparison options');
        if ('error' in original && typeof original.error !== 'string')
          return refuse(here.path, 'unsupported rule metadata');
        if (
          !('field' in original && typeof original.field === 'string' && 'value' in original) ||
          ('caseInsensitive' in original && original.caseInsensitive) ||
          ('fuzzy' in original && original.fuzzy)
        )
          return refuse(here.path, 'unsupported comparison options');
        const { field, operator, value } = original;
        const type = requiredScalarTypeOfColumn(here, field);
        if (type === 'Boolean' && operator === Operator.equals && typeof value === 'boolean')
          return { field, operator, value };
        if (type === 'String' && operator === Operator.equals && typeof value === 'string') {
          consumeBudget(here, textCost(value));
          return { field, operator, value, ...exactStringOptions };
        }
        if (type === 'String' && operator === Operator.in && Array.isArray(value) && value.length) {
          consumeBudget(here, value.length);
          const values: string[] = [];
          for (let i = 0; i < value.length; i++) {
            const descriptor = Object.getOwnPropertyDescriptor(value, i);
            if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'string')
              return refuse(here.path, 'expected string literals');
            consumeBudget(here, textCost(descriptor.value));
            values.push(descriptor.value);
          }
          return { field, operator, value: values, ...exactStringOptions };
        }
        return refuse(here.path, 'unsupported comparison');
      },
      after: (node) => {
        const shape = conditionShape(node);
        if (shape === ConditionShape.all) {
          depth--;
          return andCondition(node.all as Condition[]);
        }
        if (shape === ConditionShape.any) {
          depth--;
          return orCondition(node.any as Condition[]);
        }
        return node as Condition;
      },
    });
  };

  const followToOneRelationPath = (
    position: ReflectionPosition,
    relationPath: string,
  ): ReflectionPosition => {
    consumeBudget(position, textCost(relationPath));
    let current = position;
    for (const name of relationPath.split('.')) {
      const { at, path, depth } = current;
      consumeBudget(current);
      const relation = relationOf(schemaMap, at.resource, name);
      if (!isSingleSegmentName(name) || !relation || relation.kinds)
        return refuse(path, `unsupported relation ${name}`);
      let landed: ReflectionPosition['at'] = { resource: relation.resource };
      // why: at root, relationOf already enforces followed to-one hops without expanding unrelated deep trees.
      if (at.under) {
        const next = walkRelationPath(
          schemaMap,
          lensesAtRow(schemaMap, at.resource, at.under),
          name,
          path,
        );
        if ('issues' in next) return refuse(path, `relation ${name} outside the lens`);
        landed = next.landed;
      }
      current = { ...current, at: landed, path: `${path}.${name}`, depth: depth + 1 };
      requireStringId(current);
    }
    return current;
  };

  const reflectEntitlement = (
    position: ReflectionPosition,
    action: string,
    { anchor, where, owner }: Entitlement,
  ): Condition => {
    const { path } = position;
    if (anchor.path !== undefined && (typeof anchor.path !== 'string' || !anchor.path))
      return refuse(path, 'invalid entitlement anchor path');
    const end =
      anchor.path === undefined ? position : followToOneRelationPath(position, anchor.path);
    if (end.at.resource !== anchor.resource || !anchor.id || typeof anchor.id !== 'string')
      return refuse(path, 'unsupported entitlement anchor');
    consumeBudget(position, textCost(anchor.id));
    const field = anchor.path ? `${anchor.path}.${id}` : id;
    const anchorCondition = {
      field,
      operator: Operator.equals,
      value: anchor.id,
      ...exactStringOptions,
    };
    return andCondition([
      anchorCondition,
      where === undefined ? true : reflectCondition(position, where),
      reflectNamedAction(
        { ...position, permix: owner, path: `${path}.owner`, depth: position.depth + 1 },
        action,
      ),
    ]);
  };

  const grantIdsByTable = new Map<Record<string, ActionState>, Map<string, string[]>>();
  const indexGrantIdsByPrefix = (
    position: ReflectionPosition,
    table: Record<string, ActionState>,
  ) => {
    const cached = grantIdsByTable.get(table);
    if (cached) return cached;
    const { path } = position;
    const ids = new Map<string, string[]>();
    let prefix = '';
    let bucket: string[] | undefined;
    for (const name in table) {
      consumeBudget(position, textCost(name));
      const actions = table[name];
      for (const key in actions) {
        consumeBudget(position, textCost(key));
        if (typeof actions[key] !== 'boolean') return refuse(path, 'dynamic grant');
      }
      // Adjacent grants usually share a map and model. IDs may themselves contain colons.
      if (!bucket || !name.startsWith(prefix)) {
        const separator = name.indexOf(':', name.indexOf(':') + 1);
        if (separator < 0) continue;
        prefix = name.slice(0, separator + 1);
        bucket = ids.get(prefix) ?? [];
        ids.set(prefix, bucket);
      }
      bucket.push(name.slice(prefix.length));
    }
    grantIdsByTable.set(table, ids);
    return ids;
  };

  const reflectDirectGrants = (
    position: ReflectionPosition,
    action: string,
    table: Record<string, ActionState>,
  ): Condition => {
    const {
      permix: holderPermix,
      at: { resource },
    } = position;
    if (resource.indexOf(':') !== resource.lastIndexOf(':'))
      return refuse(position.path, 'ambiguous resource key');
    const prefix = `${resource}:`;
    const ids = indexGrantIdsByPrefix(position, table).get(prefix) ?? [];
    if (Object.hasOwn(table, prefix)) return refuse(position.path, 'empty grant key');
    if (holderPermix.check(resource, action)) return true;
    const value = ids.filter((key) => {
      consumeBudget(position, textCost(key));
      return holderPermix.check(resource, action, key);
    });
    return value.length > 0 && { field: id, operator: Operator.in, value, ...exactStringOptions };
  };

  const reflectNamedAction = (position: ReflectionPosition, action: string): Condition => {
    const { permix: holderPermix, at, path } = position;
    const { resource } = at;
    consumeBudget(position, textCost(path));
    const table = installedPermissions(holderPermix);
    if (!table) return refuse(path, 'unknown or unsettled permission table');
    if (table.superadmin) return true;
    if (additionalRules || fieldOfResource(schemaMap, resource, 'permissionRules'))
      return refuse(path, 'rules depend on the record');
    requireStringId(position);
    if (action === 'all' || action === 'any' || action in Object.prototype || action.includes('\0'))
      return refuse(path, 'reserved action');
    const key = `${permixId(holderPermix)}\0${resource}\0${action}`;
    if (activeActionKeys.has(key)) return refuse(path, 'recursive action');
    activeActionKeys.add(key);
    const schemaRule = schemaMap.permissions[resource]?.actions[action] ?? null;
    const entries = entitlementsForAction(schemaMap, resource, action, (implying) => {
      const held = table.held(resource, implying);
      consumeBudget(position, 1 + held.length);
      return held;
    });
    const condition = orCondition([
      reflectDirectGrants(position, action, table.grants),
      reflectActionRule(position, schemaRule),
      ...entries.map((entry) => reflectEntitlement(position, action, entry)),
    ]);
    activeActionKeys.delete(key);
    return condition;
  };

  const reflectActionRule = (position: ReflectionPosition, rule: ActionRule): Condition => {
    consumeBudget(position);
    if (rule == null || rule === false) return false;
    if (rule === true) return true;
    const { at, path, depth } = position;
    const next = { ...position, depth: depth + 1 };
    if (typeof rule === 'string')
      return reflectNamedAction({ ...next, path: `${path}.${rule}` }, rule);
    if ('arrayOperator' in rule) {
      const item = lensesAtListItem(schemaMap, at.resource, rule.rel);
      if (at.under || !isSingleSegmentName(rule.rel) || !item)
        return refuse(path, 'unsupported list');
      const child = reflectActionRule(
        { ...next, at: item, path: `${path}.${rule.rel}` },
        rule.condition,
      );
      return { field: rule.rel, arrayOperator: ArrayOperator.any, condition: child };
    }
    if ('rel' in rule) {
      const target = followToOneRelationPath(position, rule.rel);
      const child = reflectNamedAction(
        { ...target, path: `${target.path}.${rule.action}` },
        rule.action,
      );
      return andCondition([
        { field: `${rule.rel}.${id}`, operator: Operator.exists },
        prefixConditionFields(child, rule.rel),
      ]);
    }
    if ('rule' in rule) return reflectCondition(next, rule.rule);
    if ('any' in rule) {
      consumeBudget(position, rule.any.length);
      return orCondition(rule.any.map((child) => reflectActionRule(next, child)));
    }
    if ('all' in rule) {
      consumeBudget(position, rule.all.length);
      return andCondition(rule.all.map((child) => reflectActionRule(next, child)));
    }
    rule satisfies never;
    return false;
  };

  try {
    return {
      kind: 'exact',
      condition: reflectNamedAction(
        { at: { resource }, permix, path: `${resource}.${action}`, depth: 0 },
        action,
      ),
    };
  } catch (error) {
    if (!(error instanceof RequiresCheck)) throw error;
    return { kind: 'requiresCheck', path: error.path, reason: error.message };
  }
};
