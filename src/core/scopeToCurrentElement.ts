import {
  type Condition,
  mapCondition,
  mapLeafSources,
  parseScopeRef,
} from '@inixiative/json-rules';

/**
 * Rewrite bare value-side `{ path }` references inside a `ListCheck` item condition so they target
 * the list element (`$.<path>`, or `$$.<path>` under a nested scalar array) rather than the root record.
 */
export const scopeToCurrentElement = (condition: Condition): Condition =>
  mapCondition<number>(
    condition,
    {
      below: (_node, depth) => depth + 1,
      after: (node, depth) =>
        mapLeafSources(node, (source) => {
          if ('path' in source && typeof source.path === 'string' && !parseScopeRef(source.path))
            return { ...source, path: `${'$'.repeat(depth + 1)}.${source.path}` };
          return source;
        }) as Condition,
    },
    0,
  );
