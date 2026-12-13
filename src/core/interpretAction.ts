import type { Algebra } from './algebra';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule } from './types';

/** Every named action admits in this order. A boolean check can stop after the first grant. */
export const interpretAction = <T>(
  schemaMap: ResolvedSchemaMap,
  resource: string,
  action: string,
  algebra: Pick<Algebra<T>, 'any'>,
  granted: () => T,
  rules: (schema: ActionRule) => T,
  entitled: () => T,
): T =>
  algebra.any([
    granted,
    () => rules(schemaMap.permissions[resource]?.actions[action] ?? null),
    entitled,
  ]);
