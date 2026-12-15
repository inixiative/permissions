import { hasColumn } from '@inixiative/field-map';
import {
  andCondition,
  type Condition,
  type ConditionNode,
  check as checkRule,
  conditionShape,
  getValueShape,
  hasNoOperand,
  listBindings,
  listFields,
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
import { issueRefusesTheRead, issuesForReadsOutsideLens, type LensesAtRow } from '../lens';
import { fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';
import { suppliedModelAt } from '../supplied';
import type { Row } from '../types';
import { ReflectionRefusal } from './errors';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const stripCurrentScope = (ref: string): string => {
  const parsed = parseScopeRef(ref);
  return parsed && parsed.depth === 1 ? parsed.path : ref;
};

const isSuppliedPath = (schemaMap: ResolvedSchemaMap, ref: string): boolean => {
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
  suppliedRow: () => Row;
  path: string;
  /** When reflecting under a `ListCheck` item, any leaf reading outside its `down` tree folds to `false` (matching hydration). */
  itemLenses?: LensesAtRow;
};

/**
 * Reflect a validated positive `json-rules` condition (`{ rule }` or entitlement `where`) into a
 * self-contained record condition: supplied paths fold to literals or booleans, exact-string
 * defaults (`caseInsensitive: false`, `fuzzy: false`) are stamped, and logical groups simplify.
 */
export const reflectCondition = (
  condition: Condition,
  { schemaMap, suppliedRow, path, itemLenses }: ReflectConditionOptions,
): Condition => {
  assertPlainData(condition, path);

  const substituteSources = (
    leaf: ConditionNode,
    depth: number,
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
        const ref = depth === 0 ? stripCurrentScope(source.path) : source.path;
        if (isSuppliedPath(schemaMap, ref)) {
          const value = readOwnPath(suppliedRow(), stripCurrentScope(ref)) ?? null;
          if (value === null && role !== 'value') missingShift = true;
          return { ...omit(source, 'path'), value };
        }
        return ref === source.path ? source : { ...source, path: ref };
      }
      return source;
    });
    return { node, missingShift };
  };

  const foldSuppliedLeaf = (node: ConditionNode): boolean => {
    const [requiredBind] = listBindings(node as Condition, { required: true });
    if (requiredBind !== undefined)
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `bound value \`${requiredBind}\` cannot be reflected statically`,
      );
    const recordField = listFields(node as Condition).find(
      (field) => !isSuppliedPath(schemaMap, field),
    );
    if (recordField !== undefined)
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `supplied field \`${String(node.field)}\` compared against record path \`${recordField}\` cannot be reflected statically`,
      );
    return checkRule(node as Condition, suppliedRow()) === true;
  };

  return mapCondition<number>(
    condition,
    {
      below: (_node, depth) => depth + 1,
      after: (node, depth): Condition => {
        const shape = conditionShape(node);
        if (shape === 'all') return andCondition(node.all as Condition[]);
        if (shape === 'any') return orCondition(node.any as Condition[]);
        if (shape === null || shape === 'if')
          throw new ReflectionRefusal(
            'unsupported_condition',
            path,
            `unsupported condition shape \`${String(shape)}\``,
          );

        if (typeof node.field === 'string') {
          const field = depth === 0 ? stripCurrentScope(node.field) : node.field;
          if (isSuppliedPath(schemaMap, field)) return foldSuppliedLeaf({ ...node, field });
          if (field !== node.field) node = { ...node, field };
        }

        if (
          depth === 0 &&
          itemLenses &&
          issuesForReadsOutsideLens(schemaMap, itemLenses, node as Condition, '$', {
            supplied: true,
          }).some(issueRefusesTheRead)
        )
          return false;

        if (shape === 'array') return node as Condition;

        const { node: substituted, missingShift } = substituteSources(node, depth);
        if (missingShift) return false;

        if (shape === 'date')
          return hasNoDateOperand(substituted) ? false : (substituted as Condition);

        if (
          'value' in substituted &&
          hasNoOperand(substituted as { operator: Operator; offset?: never }, substituted.value)
        )
          return false;

        return (shape === 'field' ? stampExactStrings(substituted) : substituted) as Condition;
      },
    },
    0,
  );
};

/**
 * Rewrite bare value-side `{ path }` references inside a `ListCheck` item condition so they target
 * the list element (`$.<path>`, or `$$.<path>` under a nested scalar array) rather than the root record.
 */
export const scopeToCurrentElement = (condition: Condition): Condition =>
  mapCondition<number>(
    condition,
    {
      below: (_node, depth) => depth + 1,
      after: (node, depth) =>
        mapLeafSources(node, (source) => {
          if ('path' in source && typeof source.path === 'string' && !parseScopeRef(source.path))
            return { ...source, path: `${'$'.repeat(depth + 1)}.${source.path}` };
          return source;
        }) as Condition,
    },
    0,
  );

/**
 * Build an exact id-match condition for `ids` on `resource`'s `idField`, parsing string grant/anchor
 * ids to match the column's declared type (`String`, `Int`, safe `BigInt`, or enum).
 */
export const idMatchCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  idField: string,
  ids: readonly string[],
  path: string,
): Condition => {
  const field = fieldOfResource(schemaMap, resource, idField);
  if (!field || !hasColumn(field) || field.isList) return false;
  const nonEmpty = ids.filter((id) => id !== '');
  if (nonEmpty.length === 0) return false;
  const parsed: (string | number | bigint)[] = [];
  const seen = new Set<string | number | bigint>();
  for (const id of nonEmpty) {
    let value: string | number | bigint | undefined;
    if (field.kind === 'enum' || field.type === 'String') {
      value = id;
    } else if (field.type === 'Int') {
      const parsedNumber = Number(id);
      if (Number.isSafeInteger(parsedNumber) && String(parsedNumber) === id) value = parsedNumber;
    } else if (field.type === 'BigInt') {
      if (/^-?\d+$/.test(id)) {
        const parsedBigInt = BigInt(id);
        if (String(parsedBigInt) === id) {
          if (parsedBigInt > MAX_SAFE_BIGINT || parsedBigInt < -MAX_SAFE_BIGINT)
            throw new ReflectionRefusal(
              'unsupported_condition',
              path,
              `BigInt id \`${id}\` on \`${resource}.${idField}\` exceeds the safe integer range`,
            );
          value = parsedBigInt;
        }
      }
    } else {
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `id column \`${resource}.${idField}\` of type \`${field.type}\` cannot be reflected statically`,
      );
    }
    if (value !== undefined && !seen.has(value)) {
      seen.add(value);
      parsed.push(value);
    }
  }
  if (parsed.length === 0) return false;
  if (parsed.length === 1)
    return {
      field: idField,
      operator: Operator.equals,
      value: parsed[0],
      caseInsensitive: false,
    } as Condition;
  return {
    field: idField,
    operator: Operator.in,
    value: parsed,
    caseInsensitive: false,
  } as Condition;
};
