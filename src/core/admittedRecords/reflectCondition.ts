import { isEnumField, isScalarField, own } from '@inixiative/field-map';
import {
  andCondition,
  type Condition,
  type ConditionNode,
  ConditionShape,
  conditionShape,
  mapCondition,
  Operator,
  orCondition,
} from '@inixiative/json-rules';
import { skipsHydration } from '../permissionsAnnotation';
import { fieldMapOfResource, fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';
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
  'error',
  'caseInsensitive',
  'fuzzy',
]);

// why: json-rules reads keys regardless of enumerability, and getters can diverge across reads.
const hasOnlyVisibleKeys = (node: object, allowed: ReadonlySet<string>) =>
  Reflect.ownKeys(node).every((key) => {
    if (typeof key !== 'string' || !allowed.has(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(node, key);
    return Boolean(descriptor?.enumerable && 'value' in descriptor);
  });

type ReflectedColumn =
  | { kind: 'String' | 'Boolean' }
  | { kind: 'Enum'; members: readonly string[] | undefined };

const requiredColumn = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  name: string,
  path: string,
): ReflectedColumn => {
  const field = fieldOfResource(schemaMap, resource, name);
  if (
    !name.includes('.') &&
    field &&
    field.isRequired &&
    field.isList === false &&
    !skipsHydration(field)
  ) {
    if (isEnumField(field)) {
      const members =
        field.values ?? own(fieldMapOfResource(schemaMap, resource)?.enums, field.type);
      return { kind: 'Enum', members };
    }
    if (isScalarField(field) && (field.type === 'String' || field.type === 'Boolean'))
      return { kind: field.type };
  }
  throw new ReflectionRefusal(path, `expected a required scalar or enum column for ${name}`);
};

export const requireStringId = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  idFieldName: string,
  path: string,
) => {
  if (requiredColumn(schemaMap, resource, idFieldName, path).kind !== 'String')
    throw new ReflectionRefusal(path, 'grants require a string key');
};

const isNonEmptyStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.length > 0 && [...value].every((item) => typeof item === 'string');

const reflectComparison = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  node: ConditionNode,
  original: ConditionNode,
  path: string,
): ConditionNode => {
  if (!hasOnlyVisibleKeys(original, REFLECTED_FIELD_KEYS))
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  if (typeof node.field !== 'string' || !('value' in node) || node.caseInsensitive || node.fuzzy)
    throw new ReflectionRefusal(path, 'unsupported comparison options');
  const { field, operator, value } = node;
  const column = requiredColumn(schemaMap, resource, field, path);
  if (column.kind === 'Boolean' && operator === Operator.equals && typeof value === 'boolean')
    return { field, operator, value };
  if (column.kind !== 'Boolean' && operator === Operator.equals && typeof value === 'string') {
    if (column.kind === 'Enum' && column.members && !column.members.includes(value))
      throw new ReflectionRefusal(path, `unknown enum value ${value}`);
    return { field, operator, value, ...exactStringOptions };
  }
  if (column.kind !== 'Boolean' && operator === Operator.in && isNonEmptyStringArray(value)) {
    if (
      column.kind === 'Enum' &&
      column.members &&
      !value.every((item) => column.members?.includes(item))
    )
      throw new ReflectionRefusal(path, 'unknown enum value');
    return { field, operator, value: [...value], ...exactStringOptions };
  }
  throw new ReflectionRefusal(path, 'unsupported comparison');
};

export const reflectCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  path: string,
  consume: (cost?: number) => void,
  condition: Condition,
): Condition => {
  if (typeof condition === 'boolean') {
    consume();
    return condition;
  }
  if (!conditionShape(condition))
    throw new ReflectionRefusal(path, 'expected a literal comparison');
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
      if (shape !== ConditionShape.field)
        throw new ReflectionRefusal(path, 'expected a literal comparison');
      return reflectComparison(schemaMap, resource, node, original, path);
    },
    after: (node) => {
      const shape = conditionShape(node);
      if (shape === ConditionShape.all) return andCondition(node.all as Condition[]);
      if (shape === ConditionShape.any) return orCondition(node.any as Condition[]);
      return node as Condition;
    },
  });
};
