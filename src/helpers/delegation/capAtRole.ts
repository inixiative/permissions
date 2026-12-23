import { union } from 'es-toolkit';
import type { PermissionEntry } from '../../core/permix';
import { resourceDelegationActions } from '../../core/resourceDelegationActions';
import type { SchemaMap } from '../../core/schemaMap';

/**
 * `entry` kept at `ceiling` — the action the delegate's role maps to — by the map's chain of rules on
 * its resource: each action the ceiling reaches by pure resource delegation and the entry holds or
 * implies, as plain `true`. Null when nothing is kept. A conditional action is not held.
 */
export const capAtRole = <Action extends string = string>(
  schemaMap: SchemaMap,
  entry: PermissionEntry<NoInfer<Action>>,
  ceiling: string,
): PermissionEntry<Action> | null => {
  const held = (action: string) => (entry.actions as Record<string, unknown>)[action] === true;
  const kept = union(
    Object.keys(schemaMap.permissions[entry.resource]?.actions ?? {}),
    Object.keys(entry.actions),
  ).filter((action) => {
    const delegationActions = resourceDelegationActions(schemaMap, entry.resource, action);
    return delegationActions.has(ceiling) && [...delegationActions].some(held);
  });
  return kept.length
    ? {
        ...entry,
        actions: Object.fromEntries(kept.map((action) => [action, true])) as Partial<
          Record<Action, true>
        >,
      }
    : null;
};
