import { isScalarField } from '@inixiative/field-map';
import {
  andCondition,
  type Condition,
  ConditionShape,
  conditionShape,
  getConditionShapeKeys,
  mapCondition,
  Operator,
  orCondition,
} from '@inixiative/json-rules';
import { skipsHydration } from '../permissionsAnnotation';
import { fieldOfResource } from '../resourceNames';
import {
  consumeBudget,
  exactStringOptions,
  isSingleSegmentName,
  type ReflectionContext,
  type ReflectionPosition,
  refuse,
  textCost,
} from './context';
import { isPlainDataArray, isPlainDataObject, isPlainStringArray } from './plainData';

const DYNAMIC_FIELD_KEYS = new Set(['path', 'bind', 'bindOptional', 'offset', 'coerceType']);
const { required: FIELD_REQUIRED_KEYS, optional: FIELD_OPTIONAL_KEYS } = getConditionShapeKeys(
  ConditionShape.field,
);
const LITERAL_FIELD_KEYS = new Set(
  [...FIELD_REQUIRED_KEYS, ...FIELD_OPTIONAL_KEYS].filter((key) => !DYNAMIC_FIELD_KEYS.has(key)),
);

export const requiredScalarTypeOfColumn = (
  context: ReflectionContext,
  position: ReflectionPosition,
  name: string,
) => {
  consumeBudget(context, position, textCost(name));
  const { at, path } = position;
  const field = fieldOfResource(context.schemaMap, at.resource, name);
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

export const requireStringId = (context: ReflectionContext, position: ReflectionPosition) => {
  if (requiredScalarTypeOfColumn(context, position, context.idFieldName) !== 'String')
    refuse(position.path, 'grants require a string key');
};

export const reflectCondition = (
  context: ReflectionContext,
  position: ReflectionPosition,
  condition: Condition,
): Condition => {
  if (typeof condition === 'boolean') {
    consumeBudget(context, position);
    return condition;
  }
  if (!conditionShape(condition)) return refuse(position.path, 'expected a literal comparison');
  let depth = position.depth;
  return mapCondition(condition, {
    rewrite: (node, _scope, original) => {
      const here = { ...position, depth };
      consumeBudget(context, here);
      const shape = conditionShape(node);
      if (shape === ConditionShape.all || shape === ConditionShape.any) {
        if (!isPlainDataObject(original, (key) => key === shape || key === 'error'))
          return refuse(here.path, 'unsupported rule metadata');
        if ('error' in original && typeof original.error !== 'string')
          return refuse(here.path, 'unsupported rule metadata');
        const arms = shape === ConditionShape.all ? node.all : node.any;
        if (!isPlainDataArray(arms)) return refuse(here.path, 'unsupported rule metadata');
        consumeBudget(context, here, arms.length);
        for (const arm of arms) {
          if (typeof arm === 'boolean') consumeBudget(context, { ...position, depth: depth + 1 });
          else if (!conditionShape(arm)) return refuse(here.path, 'expected a literal comparison');
        }
        depth++;
        return node;
      }
      if (shape !== ConditionShape.field) return refuse(here.path, 'expected a literal comparison');
      if (!isPlainDataObject(original, (key) => LITERAL_FIELD_KEYS.has(key)))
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
      const type = requiredScalarTypeOfColumn(context, here, field);
      if (type === 'Boolean' && operator === Operator.equals && typeof value === 'boolean')
        return { field, operator, value };
      if (type === 'String' && operator === Operator.equals && typeof value === 'string') {
        consumeBudget(context, here, textCost(value));
        return { field, operator, value, ...exactStringOptions };
      }
      if (type === 'String' && operator === Operator.in && isPlainStringArray(value)) {
        consumeBudget(context, here, value.length);
        for (const item of value) consumeBudget(context, here, textCost(item));
        return { field, operator, value: [...value], ...exactStringOptions };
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
