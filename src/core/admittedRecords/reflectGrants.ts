import { type Condition, Operator } from '@inixiative/json-rules';
import type { ActionState } from '../permix';
import {
  consumeBudget,
  exactStringOptions,
  type ReflectionContext,
  type ReflectionPosition,
  refuse,
  textCost,
} from './context';

const indexGrantIdsByPrefix = (
  context: ReflectionContext,
  position: ReflectionPosition,
  table: Record<string, ActionState>,
) => {
  const cached = context.grantIdsByTable.get(table);
  if (cached) return cached;
  const { path } = position;
  const ids = new Map<string, string[]>();
  let prefix = '';
  let bucket: string[] | undefined;
  for (const name in table) {
    consumeBudget(context, position, textCost(name));
    const actions = table[name];
    for (const key in actions) {
      consumeBudget(context, position, textCost(key));
      if (typeof actions[key] !== 'boolean') return refuse(path, 'dynamic grant');
    }
    // Adjacent grants usually share a map and model. IDs may themselves contain colons.
    if (!bucket || !name.startsWith(prefix)) {
      const separator = name.indexOf(':', name.indexOf(':') + 1);
      if (separator < 0) continue;
      prefix = name.slice(0, separator + 1);
      bucket = ids.get(prefix) ?? [];
      ids.set(prefix, bucket);
    }
    bucket.push(name.slice(prefix.length));
  }
  context.grantIdsByTable.set(table, ids);
  return ids;
};

export const reflectDirectGrants = (
  context: ReflectionContext,
  position: ReflectionPosition,
  action: string,
  table: Record<string, ActionState>,
): Condition => {
  const {
    permix,
    at: { resource },
  } = position;
  if (resource.indexOf(':') !== resource.lastIndexOf(':'))
    return refuse(position.path, 'ambiguous resource key');
  const prefix = `${resource}:`;
  const ids = indexGrantIdsByPrefix(context, position, table).get(prefix) ?? [];
  if (Object.hasOwn(table, prefix)) return refuse(position.path, 'empty grant key');
  if (permix.check(resource, action)) return true;
  const value = ids.filter((key) => {
    consumeBudget(context, position, textCost(key));
    return permix.check(resource, action, key);
  });
  return (
    value.length > 0 && {
      field: context.idFieldName,
      operator: Operator.in,
      value,
      ...exactStringOptions,
    }
  );
};
