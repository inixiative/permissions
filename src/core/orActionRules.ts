import { isPlainObject } from 'es-toolkit';
import type { ActionRule } from './types';

const isPlainAnyGroup = (rule: ActionRule): rule is { any: ActionRule[] } =>
  isPlainObject(rule) &&
  Object.keys(rule as Record<string, unknown>).length === 1 &&
  Array.isArray((rule as { any?: unknown }).any);

/**
 * ActionRules OR-ed together: drops absent/deny (`undefined`, `null`, `false`) arms, absorbs
 * `true`, and flattens plain nested `{ any }` groups. Returns `null` when no arm survives.
 */
export const orActionRules = (rules: readonly (ActionRule | undefined)[]): ActionRule => {
  const flat: ActionRule[] = [];
  const collect = (arm: ActionRule | undefined): boolean => {
    if (arm === undefined || arm === null || arm === false) return false;
    if (arm === true) return true;
    if (isPlainAnyGroup(arm)) {
      for (const child of arm.any) {
        if (collect(child)) return true;
      }
      return false;
    }
    flat.push(arm);
    return false;
  };
  for (const rule of rules) {
    if (collect(rule)) return true;
  }
  if (flat.length === 0) return null;
  if (flat.length === 1) return flat[0] as ActionRule;
  return { any: flat };
};
