import { isEnumField, isScalarField } from '@inixiative/field-map';
import {
  andCondition,
  type Condition,
  type ConditionNode,
  ConditionShape,
  check as checkRule,
  conditionShape,
  DateOperator,
  declaredEnumValues,
  mapCondition,
  Operator,
  orCondition,
  pathSegments,
  readOwnPath,
} from '@inixiative/json-rules';
import { skipsHydration } from '../permissionsAnnotation';
import { fieldMapOfResource, fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';
import { suppliedModelAt } from '../supplied';
import type { Row } from '../types';
import { ReflectionRefusal } from './errors';

export const exactStringOptions = { caseInsensitive: false, fuzzy: false } as const;

const GROUP_KEYS = {
  [ConditionShape.all]: new Set(['all', 'error']),
  [ConditionShape.any]: new Set(['any', 'error']),
} as const;

// why: allowlist (not denylist) so any future json-rules Rule key fails closed with ReflectionRefusal.
const REFLECTED_FIELD_KEYS = new Set([
  'field',
  'operator',
  'value',
  'path',
  'error',
  'caseInsensitive',
  'fuzzy',
]);

const REFLECTED_DATE_KEYS = new Set(['field', 'dateOperator', 'value', 'path', 'error']);

const REFLECTED_DATE_OPERATORS = new Set<string>([
  DateOperator.after,
  DateOperator.before,
  DateOperator.onOrAfter,
  DateOperator.onOrBefore,
]);

// why: json-rules reads keys regardless of enumerability, and getters can diverge across reads.
const hasOnlyVisibleKeys = (node: object, allowed: ReadonlySet<string>) =>
  Reflect.ownKeys(node).every((key) => {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(node, key);
    return Boolean(descriptor?.enumerable && 'value' in descriptor);
  });

type ReflectedColumn =
  | { kind: 'String' | 'Boolean' | 'DateTime' | 'Other' }
  | { kind: 'Enum'; members: readonly string[] | undefined };

export type ResolveRelationTarget = (relationPath: string) => string;

const columnAtPath = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  fieldPath: string,
  path: string,
  resolveRelationTarget: ResolveRelationTarget,
): ReflectedColumn => {
  const segments = pathSegments(fieldPath);
  if (segments.length === 0)
    throw new ReflectionRefusal(path, `expected a column for ${fieldPath}`);
  const colName = segments[segments.length - 1] as string;
  const targetResource =
    segments.length === 1 ? resource : resolveRelationTarget(segments.slice(0, -1).join('.'));
  const field = fieldOfResource(schemaMap, targetResource, colName);
  if (field && field.isList === false && !skipsHydration(field)) {
    if (isEnumField(field))
      return {
        kind: 'Enum',
        members: declaredEnumValues(field, fieldMapOfResource(schemaMap, targetResource)?.enums),
      };
    if (isScalarField(field)) {
      if (field.type === 'String' || field.type === 'Boolean' || field.type === 'DateTime')
        return { kind: field.type };
      return { kind: 'Other' };
    }
  }
  throw new ReflectionRefusal(path, `expected a scalar or enum column for ${fieldPath}`);
};

export const requireStringId = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  idFieldName: string,
  path: string,
) => {
  const field = fieldOfResource(schemaMap, resource, idFieldName);
  if (
    idFieldName.includes('.') ||
    !field ||
    !isScalarField(field) ||
    field.type !== 'String' ||
    !field.isRequired ||
    field.isList !== false ||
    skipsHydration(field)
  )
    throw new ReflectionRefusal(path, 'grants require a string key');
};

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && [...value].every((item) => typeof item === 'string');

const isSuppliedPath = (schemaMap: ResolvedSchemaMap, fieldPath: string): boolean => {
  const head = pathSegments(fieldPath)[0] ?? '';
  return Boolean(suppliedModelAt(schemaMap, head));
};

const coerceDateValue = (value: unknown): Date | string | null => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return new Date(value);
  if (typeof value === 'string' && !Number.isNaN(Date.parse(value))) return value;
  return null;
};

/** True when a condition mentions any dotted field or value path (so it may cross relations or supplied maps). */
export const hasDottedPath = (condition: Condition): boolean => {
  let dotted = false;
  mapCondition(condition, {
    rewrite: (node) => {
      if (
        (typeof node.field === 'string' && node.field.includes('.')) ||
        (typeof node.path === 'string' && node.path.includes('.'))
      )
        dotted = true;
      return node;
    },
  });
  return dotted;
};

type LeafContext = {
  schemaMap: ResolvedSchemaMap;
  resource: string;
  path: string;
  allowSupplied: boolean;
  getSuppliedRow: () => Row;
  resolveRelationTarget: ResolveRelationTarget;
};

type Operand = { value: unknown; fromSupplied: boolean };

const resolveOperand = (context: LeafContext, node: ConditionNode): Operand | null => {
  const { schemaMap, path, allowSupplied, getSuppliedRow } = context;
  const hasValue = 'value' in node;
  const hasPath = 'path' in node;
  if (hasValue && hasPath) throw new ReflectionRefusal(path, 'unsupported comparison options');
  if (hasPath) {
    if (!allowSupplied || typeof node.path !== 'string' || !isSuppliedPath(schemaMap, node.path))
      throw new ReflectionRefusal(path, 'unsupported value path');
    return { value: readOwnPath(getSuppliedRow(), node.path) ?? null, fromSupplied: true };
  }
  return hasValue ? { value: node.value, fromSupplied: false } : null;
};

type LeafOutcome = { node: ConditionNode } | { folded: boolean };

const tryFoldSuppliedField = (context: LeafContext, node: ConditionNode): LeafOutcome | null => {
  if (typeof node.field !== 'string' || !isSuppliedPath(context.schemaMap, node.field)) return null;
  if (!context.allowSupplied)
    throw new ReflectionRefusal(context.path, 'supplied data is not allowed here');
  if (
    'path' in node &&
    (typeof node.path !== 'string' || !isSuppliedPath(context.schemaMap, node.path))
  )
    throw new ReflectionRefusal(context.path, 'unsupported comparison');
  return { folded: checkRule(node as Condition, context.getSuppliedRow()) === true };
};

const reflectFieldLeaf = (
  context: LeafContext,
  node: ConditionNode,
  original: ConditionNode,
): LeafOutcome => {
  const { schemaMap, resource, path, resolveRelationTarget } = context;
  if (!hasOnlyVisibleKeys(original, REFLECTED_FIELD_KEYS))
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  if (typeof node.field !== 'string' || node.caseInsensitive || node.fuzzy)
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  const supplied = tryFoldSuppliedField(context, node);
  if (supplied) return supplied;
  const { field, operator } = node;
  const operand = resolveOperand(context, node);
  const column = columnAtPath(schemaMap, resource, field, path, resolveRelationTarget);
  if (operator === Operator.exists) {
    if (operand !== null) throw new ReflectionRefusal(path, 'unsupported comparison options');
    return { node: { field, operator } };
  }
  if (operand === null) throw new ReflectionRefusal(path, 'unsupported comparison options');
  const { value, fromSupplied } = operand;
  if (operator === Operator.equals && value === null) return { node: { field, operator, value } };
  if (column.kind === 'Boolean' && operator === Operator.equals) {
    if (typeof value === 'boolean') return { node: { field, operator, value } };
    if (fromSupplied) return { folded: false };
  }
  if ((column.kind === 'String' || column.kind === 'Enum') && operator === Operator.equals) {
    if (typeof value !== 'string') {
      if (fromSupplied) return { folded: false };
      throw new ReflectionRefusal(path, 'unsupported comparison');
    }
    if (column.kind === 'Enum' && column.members && !column.members.includes(value)) {
      if (fromSupplied) return { folded: false };
      throw new ReflectionRefusal(path, `unknown enum value ${value}`);
    }
    return { node: { field, operator, value, ...exactStringOptions } };
  }
  if ((column.kind === 'String' || column.kind === 'Enum') && operator === Operator.in) {
    if (value === null && fromSupplied) return { folded: false };
    if (!isStringArray(value)) {
      if (fromSupplied) return { folded: false };
      throw new ReflectionRefusal(path, 'unsupported comparison');
    }
    if (value.length === 0) return { folded: false };
    if (column.kind === 'Enum' && column.members) {
      const members = column.members;
      if (fromSupplied) {
        const valid = value.filter((item) => members.includes(item));
        return valid.length === 0
          ? { folded: false }
          : { node: { field, operator, value: valid, ...exactStringOptions } };
      }
      if (!value.every((item) => members.includes(item)))
        throw new ReflectionRefusal(path, 'unknown enum value');
    }
    return { node: { field, operator, value: [...value], ...exactStringOptions } };
  }
  throw new ReflectionRefusal(path, 'unsupported comparison');
};

const reflectDateLeaf = (
  context: LeafContext,
  node: ConditionNode,
  original: ConditionNode,
): LeafOutcome => {
  const { schemaMap, resource, path, resolveRelationTarget } = context;
  if (!hasOnlyVisibleKeys(original, REFLECTED_DATE_KEYS))
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  if (typeof node.field !== 'string' || typeof node.dateOperator !== 'string')
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  const supplied = tryFoldSuppliedField(context, node);
  if (supplied) return supplied;
  if (!REFLECTED_DATE_OPERATORS.has(node.dateOperator))
    throw new ReflectionRefusal(path, 'unsupported comparison');
  const operand = resolveOperand(context, node);
  if (operand === null) throw new ReflectionRefusal(path, 'unsupported comparison options');
  const column = columnAtPath(schemaMap, resource, node.field, path, resolveRelationTarget);
  if (column.kind !== 'DateTime') throw new ReflectionRefusal(path, 'unsupported comparison');
  if (operand.value === null && operand.fromSupplied) return { folded: false };
  const dateValue = coerceDateValue(operand.value);
  if (dateValue === null) throw new ReflectionRefusal(path, 'unsupported comparison');
  return { node: { field: node.field, dateOperator: node.dateOperator, value: dateValue } };
};

export const reflectCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  path: string,
  consume: (cost?: number) => void,
  condition: Condition,
  options: {
    allowSupplied: boolean;
    getSuppliedRow: () => Row;
    resolveRelationTarget: ResolveRelationTarget;
  },
): Condition => {
  if (typeof condition === 'boolean') {
    consume();
    return condition;
  }
  if (!conditionShape(condition))
    throw new ReflectionRefusal(path, 'expected a literal comparison');
  const context: LeafContext = { schemaMap, resource, path, ...options };
  // why: evaluate.ts fills supplied rows on every `{ rule }`, throwing on malformed bridgeData even if unused.
  if (context.allowSupplied) context.getSuppliedRow();
  const foldedLeaves = new WeakMap<ConditionNode, boolean>();
  return mapCondition(condition, {
    rewrite: (node, _scope, original) => {
      consume();
      const shape = conditionShape(node);
      if (shape === ConditionShape.all || shape === ConditionShape.any) {
        if (!hasOnlyVisibleKeys(original, GROUP_KEYS[shape]))
          throw new ReflectionRefusal(path, 'unsupported rule metadata');
        const arms = node[shape];
        if (!Array.isArray(arms)) throw new ReflectionRefusal(path, 'unsupported rule metadata');
        consume(arms.length);
        return node;
      }
      const outcome =
        shape === ConditionShape.field
          ? reflectFieldLeaf(context, node, original)
          : shape === ConditionShape.date
            ? reflectDateLeaf(context, node, original)
            : null;
      if (!outcome) throw new ReflectionRefusal(path, 'expected a literal comparison');
      if ('folded' in outcome) {
        foldedLeaves.set(node, outcome.folded);
        return node;
      }
      return outcome.node;
    },
    after: (node) => {
      const folded = foldedLeaves.get(node);
      if (folded !== undefined) return folded;
      const shape = conditionShape(node);
      if (shape === ConditionShape.all) return andCondition(node.all as Condition[]);
      if (shape === ConditionShape.any) return orCondition(node.any as Condition[]);
      return node as Condition;
    },
  });
};
