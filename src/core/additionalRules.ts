import { own } from '@inixiative/field-map';
import { isPlainObject } from 'lodash-es';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule, AdditionalRules } from './types';
import { validateActionRule } from './validateActionRule';

/** Collect the non-empty additional rule maps that apply to `resource` across options and subject.
 * Throws TypeError if a defined source or resource entry is not a plain object (e.g. a legacy callback).
 */
export const additionalRuleMapsFor = (
  resource: string,
  sources: readonly (AdditionalRules | undefined)[],
): Record<string, ActionRule>[] => {
  const maps: Record<string, ActionRule>[] = [];
  for (const source of sources) {
    if (source === undefined) continue;
    if (!isPlainObject(source))
      throw new TypeError('additionalRules must be a plain object keyed by resource');
    const rules = own(source, resource);
    if (rules === undefined) continue;
    if (!isPlainObject(rules))
      throw new TypeError(`additionalRules['${resource}'] must be a plain object keyed by action`);
    maps.push(rules as Record<string, ActionRule>);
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
  additionalRules: readonly Record<string, ActionRule>[],
): void => {
  const [problem] = validateActionRule(rule, {
    schemaMap,
    resource,
    action,
    rowRules,
    additionalRules,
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
  ruleMaps: readonly Record<string, ActionRule>[],
  rowRules?: Record<string, ActionRule> | null,
): ActionRule[] =>
  ruleMaps.flatMap((rules) => {
    const rule = own(rules, action);
    if (rule === undefined) return [];
    assertStoredActionRule(schemaMap, resource, action, rule, rowRules, ruleMaps);
    return [rule];
  });
