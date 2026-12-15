import { own } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule, AdditionalRules } from './types';
import { validateActionRule } from './validateActionRule';

const assertPlainDataMap = (value: unknown, label: string): Record<string, unknown> => {
  if (!isPlainObject(value)) throw new TypeError(`${label} must be a plain object`);
  const record = value as Record<string, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (!descriptor?.enumerable || !('value' in descriptor))
      throw new TypeError(`${label}['${String(key)}'] must be an enumerable data property`);
  }
  return record;
};

/** Assert that an `AdditionalRules` map (if provided) is a plain object whose entries are plain action maps. */
export const assertAdditionalRulesSource = (source: AdditionalRules | undefined): void => {
  if (source === undefined) return;
  const map = assertPlainDataMap(source, 'additionalRules');
  for (const [resource, rules] of Object.entries(map)) {
    if (rules !== undefined) assertPlainDataMap(rules, `additionalRules['${resource}']`);
  }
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

/** Validate one stored or additional rule against the schema map and throw if refused. */
export const assertStoredActionRule = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  rule: ActionRule,
  rowRules: Record<string, ActionRule> | null | undefined,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
): void => {
  const [problem] = validateActionRule(rule, {
    schemaMap,
    resource,
    action,
    rowRules,
    additionalRules: additionalRuleMaps,
  }).errors;
  if (problem)
    throw new Error(
      `a rule for \`${resource}.${action}\` stored outside the map is refused: \`${problem.path}\`: ${problem.message}`,
    );
};

/** Extract and validate every additional rule for `(resource, action)` across the given maps. */
export const validatedAdditionalRulesFor = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
  rowRules?: Record<string, ActionRule> | null,
): ActionRule[] =>
  additionalRuleMaps.flatMap((rules) => {
    const rule = own(rules, action);
    if (rule === undefined) return [];
    assertStoredActionRule(schemaMap, resource, action, rule, rowRules, additionalRuleMaps);
    return [rule];
  });
