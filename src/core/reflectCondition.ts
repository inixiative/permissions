import {
  andCondition,
  type Condition,
  type ConditionNode,
  check as checkRule,
  conditionShape,
  getValueShape,
  hasNoOperand,
  listBindings,
  mapCondition,
  mapLeafSources,
  Operator,
  orCondition,
  parseScopeRef,
  pathSegments,
  readOwnPath,
  ValueShape,
} from '@inixiative/json-rules';
import { omit } from 'lodash-es';
import {
  isDateTimePathInRuleLens,
  issueRefusesTheRead,
  issuesForReadsOutsideLens,
  type LensesAtRow,
} from './lens';
import { ReflectionRefusal } from './reflectionErrors';
import type { ResolvedSchemaMap } from './schemaMap';
import { suppliedModelAt } from './supplied';
import type { Row } from './types';

export const stripCurrentScope = (ref: string): string => {
  const parsed = parseScopeRef(ref);
  return parsed && parsed.depth === 1 ? parsed.path : ref;
};

export const isSuppliedPath = (schemaMap: ResolvedSchemaMap, ref: string): boolean => {
  const head = pathSegments(stripCurrentScope(ref))[0];
  return head !== undefined && suppliedModelAt(schemaMap, head) !== undefined;
};

const assertPlainData = (value: unknown, path: string): void => {
  if (typeof value !== 'object' || value === null || value instanceof Date) return;
  if (value instanceof RegExp) {
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (key !== 'lastIndex' || !descriptor || !('value' in descriptor))
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `RegExp property \`${String(key)}\` cannot be reflected statically`,
        );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) {
      if (!Object.hasOwn(value, index))
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          'sparse condition arrays cannot be reflected statically',
        );
    }
    for (const key of Reflect.ownKeys(value)) {
      if (key === 'length') continue;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor?.enumerable || !('value' in descriptor))
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `condition array property \`${String(key)}\` must be an enumerable data property`,
        );
      assertPlainData(descriptor.value, path);
    }
    return;
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor))
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `condition property \`${String(key)}\` must be an enumerable data property`,
      );
    assertPlainData(descriptor.value, path);
  }
};

const isNumericLiteral = (value: unknown): boolean =>
  typeof value === 'number' && Number.isFinite(value);

const isNumericLiteralOperand = (node: ConditionNode): boolean => {
  if (!('value' in node) || 'path' in node || 'bind' in node || node.coerceType === 'String')
    return false;
  if (isNumericLiteral(node.value)) return true;
  return Array.isArray(node.value) && node.value.length > 0 && node.value.every(isNumericLiteral);
};

const stampExactStrings = (node: ConditionNode): ConditionNode => {
  const operator = node.operator as Operator;
  const valueShape = getValueShape(operator, 'field');
  if (
    valueShape !== ValueShape.scalar &&
    valueShape !== ValueShape.array &&
    valueShape !== ValueShape.string
  ) {
    return node;
  }
  if (operator === Operator.equals && 'value' in node && node.value === null) return node;
  if (valueShape !== ValueShape.string && isNumericLiteralOperand(node)) return node;
  return {
    ...node,
    caseInsensitive: (node.caseInsensitive as boolean | undefined) ?? false,
    ...(operator === Operator.contains
      ? { fuzzy: (node.fuzzy as boolean | undefined) ?? false }
      : {}),
  };
};

type ReflectConditionOptions = {
  schemaMap: ResolvedSchemaMap;
  /** Which root paths are known at reflection time (default: supplied paths, for `admittedRecords`). */
  isKnownPath?: (ref: string) => boolean;
  /** Lazily supplies the row holding every known path's value. */
  knownRow: () => Row;
  path: string;
  /** Resource for the record side, used to guard DateTime coercion asymmetry when flipping `equals`. */
  resource?: string;
  /** When reflecting under a `ListCheck` item, any leaf reading outside its `down` tree folds to `false` (matching hydration). */
  itemLenses?: LensesAtRow;
};

/**
 * Reflect a validated positive `json-rules` condition (`{ rule }` or entitlement `where`) into a
 * self-contained condition over the symbolic side: known paths fold to literals or booleans (with
 * symmetric `equals` flipping when a known field compares against a symbolic path), exact-string
 * defaults (`caseInsensitive: false`, `fuzzy: false`) are stamped, and logical groups simplify.
 */
export const reflectCondition = (
  condition: Condition,
  { schemaMap, isKnownPath, knownRow, path, resource, itemLenses }: ReflectConditionOptions,
): Condition => {
  if (typeof condition === 'boolean') return condition;
  assertPlainData(condition, path);

  const known = isKnownPath ?? ((ref: string) => isSuppliedPath(schemaMap, ref));
  const readKnown = (stripped: string): unknown => readOwnPath(knownRow(), stripped);

  const substituteSources = (
    leaf: ConditionNode,
  ): { node: ConditionNode; missingShift: boolean } => {
    let missingShift = false;
    const node = mapLeafSources(leaf, (source, role) => {
      if ('bind' in source && source.bind !== undefined) {
        if (source.bindOptional === true) {
          if (role !== 'value') missingShift = true;
          return { ...omit(source, 'bind', 'bindOptional'), value: null };
        }
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `bound value \`${String(source.bind)}\` cannot be reflected statically`,
        );
      }
      if ('path' in source && typeof source.path === 'string') {
        const stripped = stripCurrentScope(source.path);
        if (known(stripped)) {
          const value = readKnown(stripped) ?? null;
          if (value === null && role !== 'value') missingShift = true;
          return { ...omit(source, 'path'), value };
        }
        return stripped === source.path ? source : { ...source, path: stripped };
      }
      return source;
    });
    return { node, missingShift };
  };

  const foldOrFlipKnownLeaf = (
    node: ConditionNode,
    shape: 'field' | 'date',
    rawField: string,
    strippedField: string,
  ): Condition => {
    const requiredBindings = listBindings(node as Condition, { required: true });
    if (requiredBindings.length > 0)
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `bound value \`${requiredBindings[0]}\` cannot be reflected statically`,
      );
    const symbolicPaths: string[] = [];
    mapLeafSources(node, (source) => {
      if ('path' in source && typeof source.path === 'string') {
        const stripped = stripCurrentScope(source.path);
        if (!known(stripped)) symbolicPaths.push(stripped);
      }
      return source;
    });
    if (symbolicPaths.length === 0) return checkRule(node as Condition, knownRow()) === true;

    const [symbolicField] = symbolicPaths;
    if (
      shape !== 'field' ||
      node.operator !== Operator.equals ||
      node.offset !== undefined ||
      typeof node.path !== 'string' ||
      symbolicPaths.length !== 1 ||
      symbolicField === undefined ||
      'bind' in node
    )
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `field \`${rawField}\` compared against \`${symbolicField ?? ''}\` cannot be reflected statically`,
      );

    const knownValue = readKnown(strippedField) ?? null;

    let coerceType = node.coerceType;
    if (coerceType === undefined && resource !== undefined) {
      const targetIsDateTime = isDateTimePathInRuleLens(schemaMap, resource, symbolicField);
      if (knownValue instanceof Date) {
        if (!targetIsDateTime)
          throw new ReflectionRefusal(
            'unsupported_condition',
            path,
            `Date value on \`${rawField}\` compared against non-DateTime path \`${symbolicField}\` without \`coerceType\` cannot be reflected statically`,
          );
        coerceType = 'DateTime';
      } else if (knownValue !== null && targetIsDateTime) {
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `field \`${rawField}\` compared against DateTime path \`${symbolicField}\` without \`coerceType\` cannot be reflected statically`,
        );
      }
    }

    const flipped: ConditionNode = {
      ...omit(node, 'path'),
      field: symbolicField,
      value: knownValue,
      ...(coerceType !== undefined ? { coerceType } : {}),
    };
    return stampExactStrings(flipped) as Condition;
  };

  return mapCondition<undefined>(
    condition,
    {
      // Positive rules forbid `if`, `array`, and `aggregate`; refuse any unsupported shape fail-closed
      // before descending into child slots.
      below: (node) => {
        const shape = conditionShape(node);
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `unsupported condition shape \`${String(shape)}\``,
        );
      },
      after: (node): Condition => {
        const shape = conditionShape(node);
        if (shape === 'all') return andCondition(node.all as Condition[]);
        if (shape === 'any') return orCondition(node.any as Condition[]);
        if (shape !== 'field' && shape !== 'date')
          throw new ReflectionRefusal(
            'unsupported_condition',
            path,
            `unsupported condition shape \`${String(shape)}\``,
          );

        if (
          itemLenses &&
          issuesForReadsOutsideLens(schemaMap, itemLenses, node as Condition, '$', {
            supplied: true,
          }).some(issueRefusesTheRead)
        )
          return false;

        const strippedField =
          typeof node.field === 'string' ? stripCurrentScope(node.field) : undefined;
        if (strippedField !== undefined && known(strippedField))
          return foldOrFlipKnownLeaf(node, shape, node.field as string, strippedField);

        const normalized: ConditionNode =
          strippedField !== undefined && strippedField !== node.field
            ? { ...node, field: strippedField }
            : node;
        const { node: substituted, missingShift } = substituteSources(normalized);
        if (missingShift) return false;

        if (
          hasNoOperand(
            substituted as Parameters<typeof hasNoOperand>[0],
            'value' in substituted ? substituted.value : {},
          )
        )
          return false;

        if (shape === 'date') return substituted as Condition;
        return stampExactStrings(substituted) as Condition;
      },
    },
    undefined,
  );
};
