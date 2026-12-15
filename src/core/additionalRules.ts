import { own } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule, AdditionalRules } from './types';
import { validateActionRule } from './validateActionRule';

const assertPlainDataMap = (value: unknown, label: string): Record<string, unknown> => {
  if (!isPlainObject(value)) throw new TypeError(`${label} must be a plain object`);
  const record = value as Record<string, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== 'string')
      throw new TypeError(`${label} cannot contain symbol key \`${String(key)}\``);
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor?.enumerable || !('value' in descriptor))
      throw new TypeError(`${label}['${key}'] must be an enumerable data property`);
  }
  return record;
};

/**
 * Recursively validate and snapshot a stored JSON value (as read from a `permissionRules` JSON/JSONB
 * column): only plain objects (string keys, enumerable data properties), plain dense arrays,
 * strings, finite numbers, booleans, and `null`. Rejects getters, symbols, `undefined`, `RegExp`,
 * `Date`, `BigInt`, functions, `Array` subclasses, and circular references.
 */
const clonePlainJson = (value: unknown, label: string, seen: Set<object>): unknown => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${label} must be a finite JSON number`);
    return value;
  }
  if (typeof value !== 'object')
    throw new TypeError(`${label} must be plain JSON data (got ${typeof value})`);
  if (seen.has(value)) throw new TypeError(`${label} cannot contain circular references`);
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype)
        throw new TypeError(`${label} must be a plain Array`);
      const out: unknown[] = [];
      for (const key of Reflect.ownKeys(value)) {
        if (key === 'length') continue;
        if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key))
          throw new TypeError(`${label} contains unexpected array property \`${String(key)}\``);
        const descriptor = Object.getOwnPropertyDescriptor(value, key);
        if (!descriptor?.enumerable || !('value' in descriptor))
          throw new TypeError(`${label}[${key}] must be an enumerable data property`);
      }
      for (let index = 0; index < value.length; index++) {
        if (!Object.hasOwn(value, index))
          throw new TypeError(`${label}[${index}] cannot be a sparse hole`);
        out.push(clonePlainJson(value[index], `${label}[${index}]`, seen));
      }
      return out;
    }
    const record = assertPlainDataMap(value, label);
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(record)) {
      out[key] = clonePlainJson(entry, `${label}.${key}`, seen);
    }
    return out;
  } finally {
    seen.delete(value);
  }
};

/** Assert that an `AdditionalRules` map (if provided) is a plain object whose entries are plain action maps. */
export const assertAdditionalRulesSource = (source: AdditionalRules | undefined): void => {
  if (source === undefined) return;
  const map = assertPlainDataMap(source, 'additionalRules');
  for (const [resource, rules] of Object.entries(map)) {
    if (rules !== undefined) assertPlainDataMap(rules, `additionalRules['${resource}']`);
  }
};

/**
 * Validate and deep-snapshot a `rowRuleShapes` map so stored JSON shapes cannot hold getters,
 * non-JSON values, `Array` subclasses, or mutate after reflection returns.
 */
export const snapshotRowRuleShapes = <R extends string>(
  source: Partial<Record<R, readonly Record<string, ActionRule>[]>> | undefined,
): Partial<Record<R, readonly Record<string, ActionRule>[]>> | undefined => {
  if (source === undefined) return undefined;
  const map = assertPlainDataMap(source, 'rowRuleShapes');
  const snapshot: Record<string, readonly Record<string, ActionRule>[]> = {};
  for (const [resource, shapes] of Object.entries(map)) {
    if (shapes === undefined) continue;
    if (!Array.isArray(shapes) || Object.getPrototypeOf(shapes) !== Array.prototype)
      throw new TypeError(`rowRuleShapes['${resource}'] must be a plain array of JSON action maps`);
    for (const key of Reflect.ownKeys(shapes)) {
      if (key === 'length') continue;
      if (typeof key !== 'string' || !/^(0|[1-9]\d*)$/.test(key))
        throw new TypeError(
          `rowRuleShapes['${resource}'] contains unexpected array property \`${String(key)}\``,
        );
      const descriptor = Object.getOwnPropertyDescriptor(shapes, key);
      if (!descriptor?.enumerable || !('value' in descriptor))
        throw new TypeError(
          `rowRuleShapes['${resource}'][${key}] must be an enumerable data property`,
        );
    }
    const clonedShapes: Record<string, ActionRule>[] = [];
    for (let index = 0; index < shapes.length; index++) {
      if (!Object.hasOwn(shapes, index))
        throw new TypeError(`rowRuleShapes['${resource}'][${index}] cannot be a sparse hole`);
      const label = `rowRuleShapes['${resource}'][${index}]`;
      assertPlainDataMap(shapes[index], label);
      clonedShapes.push(
        clonePlainJson(shapes[index], label, new Set()) as Record<string, ActionRule>,
      );
    }
    snapshot[resource] = clonedShapes;
  }
  return snapshot as Partial<Record<R, readonly Record<string, ActionRule>[]>>;
};

/** Collect the additional rule maps that apply to `resource` across factory options and subject. */
export const additionalRuleMapsFor = (
  resource: string,
  sources: readonly (AdditionalRules | undefined)[],
): Record<string, ActionRule>[] => {
  const maps: Record<string, ActionRule>[] = [];
  for (const source of sources) {
    if (source === undefined) continue;
    const rules = own(source, resource);
    if (rules !== undefined) maps.push(rules as Record<string, ActionRule>);
  }
  return maps;
};

/** Return the validation error for one stored or additional rule, or null when accepted. */
export const storedActionRuleError = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  rule: ActionRule,
  rowRules: Record<string, ActionRule> | null | undefined,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
): Error | null => {
  const [problem] = validateActionRule(rule, {
    schemaMap,
    resource,
    action,
    rowRules,
    additionalRules: additionalRuleMaps,
  }).errors;
  return problem
    ? new Error(
        `a rule for \`${resource}.${action}\` stored outside the map is refused: \`${problem.path}\`: ${problem.message}`,
      )
    : null;
};

/** Validate one stored or additional rule against the schema map and throw if refused. */
export const assertStoredActionRule = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  rule: ActionRule,
  rowRules: Record<string, ActionRule> | null | undefined,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
): void => {
  const error = storedActionRuleError(
    schemaMap,
    resource,
    action,
    rule,
    rowRules,
    additionalRuleMaps,
  );
  if (error) throw error;
};

/** Extract and validate every additional rule for `(resource, action)` across the given maps. */
export const validatedAdditionalRulesFor = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
  rowRules?: Record<string, ActionRule> | null,
  onInvalid?: (rule: ActionRule, error: Error) => void,
): ActionRule[] =>
  additionalRuleMaps.flatMap((rules) => {
    const rule = own(rules, action);
    if (rule === undefined) return [];
    const error = storedActionRuleError(
      schemaMap,
      resource,
      action,
      rule,
      rowRules,
      additionalRuleMaps,
    );
    if (!error) return [rule];
    if (onInvalid) {
      onInvalid(rule, error);
      return [];
    }
    throw error;
  });
