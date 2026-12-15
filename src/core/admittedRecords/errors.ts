import type { ActionRule } from '../types';

/**
 * Why `makeRebacAdmittedRecords` refused to reflect an action into a static `Condition`:
 * - `opaque_permix`: the `PermixLike` was not created by `createPermissions`, so its grants cannot be inspected.
 * - `callback_grant`: an installed grant uses a runtime callback function.
 * - `row_permission_rules`: the resource carries a per-row `permissionRules` column.
 * - `cross_source_bridge`: a `{ rel, action }` hop crosses a joined bridge into another data source.
 * - `cycle`: the action recurses across relation hops into itself.
 * - `unsupported_condition`: a condition, binding, accessor property, or resource id type cannot be reflected statically.
 */
export type ReflectionRefusalCode =
  | 'opaque_permix'
  | 'callback_grant'
  | 'row_permission_rules'
  | 'cross_source_bridge'
  | 'cycle'
  | 'unsupported_condition';

/** Details reported to `onInvalidStoredRule` when a stored rule is quarantined during reflection. */
export type InvalidStoredRule = {
  resource: string;
  action: string;
  source: 'rowRule' | 'additionalRule';
  rule: ActionRule;
  error: Error;
};

/**
 * Thrown by `makeRebacAdmittedRecords` when an action's exact admitted record set cannot be
 * represented as a static `json-rules` `Condition` (fail-closed: never silently widens or narrows).
 */
export class ReflectionRefusal extends Error {
  readonly code: ReflectionRefusalCode;
  readonly path: string;

  constructor(code: ReflectionRefusalCode, path: string, message: string) {
    super(message);
    this.name = 'ReflectionRefusal';
    this.code = code;
    this.path = path;
  }
}
