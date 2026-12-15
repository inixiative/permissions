import {
  ArrayOperator,
  type Condition,
  check as checkRule,
  listFields,
  mapCondition,
  mapLeafSources,
  parseScopeRef,
} from '@inixiative/json-rules';
import { isPlainObject } from 'lodash-es';
import type { Row } from './types';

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

type PreparedListItemRule = {
  scoped: Condition;
  /** Deduplicated, sorted outer-record paths read via `$$.` (empty when the rule reads no outer fields). */
  outerPaths: readonly string[];
};

const preparedCache = new WeakMap<object, PreparedListItemRule>();

/**
 * Prepare a list-item `{ rule }` once per frozen condition object: rewrites bare value `{ path }`
 * refs to `$.` and extracts every `$$.` outer-record path via json-rules' `listFields`.
 */
export const prepareListItemRule = (condition: Condition): PreparedListItemRule => {
  if (typeof condition !== 'object' || condition === null)
    return { scoped: condition, outerPaths: [] };
  const cached = preparedCache.get(condition);
  if (cached) return cached;
  const scoped = scopeToCurrentElement(condition);
  const outerPaths = listFields({
    arrayOperator: ArrayOperator.any,
    condition: scoped,
  } as Condition);
  const prepared: PreparedListItemRule = { scoped, outerPaths };
  if (Object.isFrozen(condition)) preparedCache.set(condition, prepared);
  return prepared;
};

const OUTER_SCOPE_SENTINEL = '\u0001outer.';

/**
 * Namespace `$$.` `field` refs before json-rules' positive validation pass so `exists` / `rowKey`
 * in one scope (`x` / `$.x`) cannot satisfy a match or null check in the other (`$$.x`).
 */
export const namespaceOuterScopeFields = (rule: unknown): unknown => {
  if (!isPlainObject(rule)) return rule;
  const node = rule as Record<string, unknown>;
  if (Array.isArray(node.all)) return { ...node, all: node.all.map(namespaceOuterScopeFields) };
  if (Array.isArray(node.any)) return { ...node, any: node.any.map(namespaceOuterScopeFields) };
  if (typeof node.field === 'string') {
    const parsed = parseScopeRef(node.field);
    if (parsed && parsed.depth === 2)
      return { ...node, field: `$$.${OUTER_SCOPE_SENTINEL}${parsed.path}` };
  }
  return node;
};

export const stripOuterScopeSentinel = (message: string): string =>
  message.replaceAll(OUTER_SCOPE_SENTINEL, '');

// Non-column key used solely to hand json-rules a 2-element scope stack `[outerRecord, item]` without cloning prefixes.
const SYNTHETIC_LIST_KEY = '\u0000';

/** Evaluate a `{ rule }` condition on `filled`, supplying `outerRecord` for any `$$.` outer-scope refs. */
export const checkListItemRule = (
  condition: Condition,
  filled: Row,
  outerRecord: Row | undefined,
): boolean => {
  if (outerRecord) {
    const { scoped, outerPaths } = prepareListItemRule(condition);
    if (outerPaths.length > 0) {
      const wrapped = {
        field: SYNTHETIC_LIST_KEY,
        arrayOperator: ArrayOperator.any,
        condition: scoped,
      };
      return checkRule(wrapped, { ...outerRecord, [SYNTHETIC_LIST_KEY]: [filled] }) === true;
    }
  }
  return checkRule(condition, filled) === true;
};
