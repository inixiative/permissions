import {
  andCondition,
  type Condition,
  type ConditionNode,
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
import { isPlainObject, omit } from 'lodash-es';
import {
  isDateTimePathInRuleLens,
  issueRefusesTheRead,
  issuesForReadsOutsideLens,
  type LensesAtRow,
} from './lens';
import { ReflectionRefusal } from './reflectionErrors';
import type { ResolvedSchemaMap } from './schemaMap';
import { checkListItemRule, prepareListItemRule } from './scopeToCurrentElement';
import { suppliedModelAt } from './supplied';
import type { Row } from './types';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

export const isSafeBigInt = (value: bigint): boolean =>
  value <= MAX_SAFE_BIGINT && value >= -MAX_SAFE_BIGINT;

export const stripCurrentScope = (ref: string): string => {
  const parsed = parseScopeRef(ref);
  return parsed && parsed.depth === 1 ? parsed.path : ref;
};

const outerScopePath = (ref: string): string | null => {
  const parsed = parseScopeRef(ref);
  return parsed && parsed.depth === 2 ? parsed.path : null;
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

const hasNoDateOperand = (node: ConditionNode): boolean => {
  if ('value' in node) {
    if (node.value == null) return true;
    if (Array.isArray(node.value) && node.value.some((value) => value == null)) return true;
  }
  if (isPlainObject(node.offset)) {
    const offset = node.offset as Record<string, unknown>;
    if ('value' in offset && offset.value == null) return true;
  }
  return false;
};

const stampExactStrings = (node: ConditionNode): ConditionNode => {
  const operator = node.operator as Operator;
  if (getValueShape(operator, 'field') === ValueShape.none) return node;
  if (operator === Operator.equals && 'value' in node && node.value === null) return node;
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
  /** Outer record for `$$.` list-item references (when concrete, e.g. `admittedActors`). When omitted, any `$$.` ref fails closed. */
  outerRow?: Row;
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
  {
    schemaMap,
    isKnownPath,
    knownRow,
    outerRow,
    path,
    resource,
    itemLenses,
  }: ReflectConditionOptions,
): Condition => {
  assertPlainData(condition, path);

  if (outerRow === undefined) {
    // why: json-rules `toPrisma`/`toSql` refuse `$$.` outer-scope refs, so reflect fails closed with ReflectionRefusal.
    const [outerPath] = prepareListItemRule(condition).outerPaths;
    if (outerPath !== undefined)
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `outer-scope ref \`$$.${outerPath}\` cannot be reflected into a compiled query`,
      );
  }

  const known = isKnownPath ?? ((ref: string) => isSuppliedPath(schemaMap, ref));
  const isKnownRef = (ref: string): boolean =>
    (outerRow !== undefined && outerScopePath(ref) !== null) || known(stripCurrentScope(ref));
  const readKnownRef = (ref: string): unknown => {
    const outPath = outerRow !== undefined ? outerScopePath(ref) : null;
    return outPath !== null && outerRow !== undefined
      ? readOwnPath(outerRow, outPath)
      : readOwnPath(knownRow(), stripCurrentScope(ref));
  };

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
        if (isKnownRef(source.path)) {
          const value = readKnownRef(source.path) ?? null;
          if (value === null && role !== 'value') missingShift = true;
          return { ...omit(source, 'path'), value };
        }
        const ref = stripCurrentScope(source.path);
        return ref === source.path ? source : { ...source, path: ref };
      }
      return source;
    });
    return { node, missingShift };
  };

  const foldOrFlipKnownLeaf = (
    node: ConditionNode,
    shape: 'field' | 'date',
    rawField: string,
  ): Condition => {
    const [requiredBind] = listBindings(node as Condition, { required: true });
    if (requiredBind !== undefined)
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `bound value \`${requiredBind}\` cannot be reflected statically`,
      );

    const symbolicPaths: string[] = [];
    mapLeafSources(node, (source) => {
      if ('path' in source && typeof source.path === 'string' && !isKnownRef(source.path)) {
        symbolicPaths.push(stripCurrentScope(source.path));
      }
      return source;
    });
    if (symbolicPaths.length === 0)
      return checkListItemRule(node as Condition, knownRow(), outerRow);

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

    const knownValue = readKnownRef(rawField) ?? null;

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

        if (typeof node.field === 'string' && isKnownRef(node.field))
          return foldOrFlipKnownLeaf(node, shape, node.field);

        const field = typeof node.field === 'string' ? stripCurrentScope(node.field) : undefined;
        const normalized: ConditionNode =
          field !== undefined && field !== node.field ? { ...node, field } : node;
        const { node: substituted, missingShift } = substituteSources(normalized);
        if (missingShift) return false;

        if (shape === 'date')
          return hasNoDateOperand(substituted) ? false : (substituted as Condition);

        if (
          'value' in substituted &&
          hasNoOperand(substituted as { operator: Operator; offset?: never }, substituted.value)
        )
          return false;

        return stampExactStrings(substituted) as Condition;
      },
    },
    undefined,
  );
};
