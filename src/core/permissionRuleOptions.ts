import {
  Operator,
  pathSegments,
  type ValidateRuleOptions,
  validateRule,
} from '@inixiative/json-rules';
import { idField } from './recordId';
import { conjuncts, isExclusion } from './whereConjuncts';

/**
 * Base json-rules options for positive conditions. For the full policy, including guarded
 * exclusions, use validateActionRule with a map or entitlementProblem and the entitlement lens.
 */
export const permissionRuleOptions = (): Required<
  Pick<ValidateRuleOptions, 'positive' | 'rowKey'>
> => ({ positive: true, rowKey: idField() });

const isScalarLiteral = (value: unknown) =>
  typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

/** A permission condition must be positive apart from literal exclusions beside their own exists. */
export const validatePermissionCondition = (condition: unknown) => {
  const options = permissionRuleOptions();
  if (!condition || typeof condition !== 'object' || !('all' in condition))
    return validateRule(condition, options);
  const parts = conjuncts(condition);
  if (!parts.some(isExclusion)) return validateRule(condition, options);
  const shape = validateRule(condition);
  if (!shape.ok) return shape;

  const guarded = new Set<string>();
  for (const part of parts) {
    if (
      part &&
      typeof part === 'object' &&
      'operator' in part &&
      part.operator === Operator.exists &&
      'field' in part &&
      typeof part.field === 'string' &&
      Object.keys(part).length === 2
    )
      guarded.add(part.field);
  }
  // why: keep every index for diagnostics and every guard for the other positive conditions
  const all = parts.map((part) => {
    if (!isExclusion(part) || !guarded.has(part.field)) return part;
    const { field, operator, value } = part;
    const segments = pathSegments(field);
    if (segments.length !== 1 || segments[0] !== field || field.includes(':')) return part;
    const literal =
      operator === Operator.notEquals
        ? isScalarLiteral(value)
        : Array.isArray(value) && value.length > 0 && Array.from(value).every(isScalarLiteral);
    return literal ? true : part;
  });
  return validateRule({ all }, options);
};
