import { type ValidateRuleOptions, validateRule } from '@inixiative/json-rules';
import { idField } from './recordId';

/**
 * Base json-rules options for positive conditions. For the full policy, including guarded
 * exclusions, use validateActionRule with a map or entitlementProblem and the entitlement lens.
 */
export const permissionRuleOptions = (): Required<
  Pick<ValidateRuleOptions, 'positive' | 'rowKey'>
> => ({ positive: 'strict', rowKey: idField() });

/** A permission condition must be positive apart from literal exclusions beside their own exists. */
export const validatePermissionCondition = (condition: unknown) =>
  validateRule(condition, { ...permissionRuleOptions(), positive: 'guardedExclusions' });
