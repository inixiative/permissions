import type { ActionRule } from '../types';

export { ReflectionRefusal, type ReflectionRefusalCode } from '../reflectionErrors';

/** Details reported to `onInvalidStoredRule` when a stored rule is quarantined during reflection. */
export type InvalidStoredRule = {
  resource: string;
  action: string;
  source: 'rowRule' | 'additionalRule';
  rule: ActionRule;
  error: Error;
};
