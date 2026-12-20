import type { ValidateRuleOptions } from '@inixiative/json-rules';
import { idField } from './recordId';

/**
 * The json-rules options permissions validates every `{ rule }` and entitlement `where` with:
 * positive, a null check allowed beside an `exists` on its row's id field. An editor of stored
 * rules passes the same ones, so it offers what a check accepts.
 */
export const permissionRuleOptions = (): Required<
  Pick<ValidateRuleOptions, 'positive' | 'rowKey'>
> => ({ positive: true, rowKey: idField() });
