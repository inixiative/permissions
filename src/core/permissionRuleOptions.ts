import type { ValidateRuleOptions } from '@inixiative/json-rules';
import { idField } from './recordId';

/**
 * Positive rules for action editors, including null checks beside an exists on the row key.
 * Use entitlementProblem for an entitlement, whose where may also include guarded exclusions.
 */
export const permissionRuleOptions = (): Required<
  Pick<ValidateRuleOptions, 'positive' | 'rowKey'>
> => ({ positive: true, rowKey: idField() });
