/**
 * Deterministic, lossless structural key for plain JSON-like values (plus Date, RegExp, BigInt).
 * Returns `null` for any value that `assertPlainData` would refuse (sparse arrays, arrays with
 * extra own properties, `RegExp` with own properties beyond data `lastIndex`, getters or
 * non-enumerable/symbol properties, or non-plain objects) so callers never group or deduplicate
 * unvalidated/poisoned structures with clean ones.
 */
export const losslessValueKey = (
  value: unknown,
  cache?: WeakMap<object, string | null>,
): string | null => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return `${kind}:${JSON.stringify(value)}`;
  if (kind === 'number') return `number:${Object.is(value, -0) ? '-0' : String(value)}`;
  if (kind === 'bigint') return `bigint:${value.toString()}`;
  if (kind !== 'object') return null;

  const objectValue = value as object;
  if (cache) {
    const cached = cache.get(objectValue);
    if (cached !== undefined) return cached;
  }

  let result: string | null = null;
  if (value instanceof Date) {
    if (Reflect.ownKeys(value).length === 0) {
      result = Number.isNaN(value.getTime()) ? 'date:NaN' : `date:${value.toISOString()}`;
    }
  } else if (value instanceof RegExp) {
    let cleanRegExp = true;
    for (const key of Reflect.ownKeys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (key !== 'lastIndex' || !descriptor || !('value' in descriptor)) {
        cleanRegExp = false;
        break;
      }
    }
    if (cleanRegExp) result = `re:${JSON.stringify(value.source)}:${value.flags}`;
  } else if (Array.isArray(value)) {
    // Reject sparse arrays, annotated arrays (extra own keys beyond 0..length-1 and length),
    // and non-enumerable or accessor element descriptors.
    if (Reflect.ownKeys(value).length === value.length + 1) {
      const items: string[] = [];
      let ok = true;
      for (let i = 0; i < value.length; i++) {
        const descriptor = Object.getOwnPropertyDescriptor(value, i);
        if (!descriptor?.enumerable || !('value' in descriptor)) {
          ok = false;
          break;
        }
        const itemKey = losslessValueKey(descriptor.value, cache);
        if (itemKey === null) {
          ok = false;
          break;
        }
        items.push(itemKey);
      }
      if (ok) result = `[${items.join(',')}]`;
    }
  } else {
    const prototype = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const keys = Object.keys(value);
      if (Reflect.ownKeys(value).length === keys.length) {
        keys.sort();
        const entries: string[] = [];
        let ok = true;
        for (const key of keys) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key);
          if (!descriptor?.enumerable || !('value' in descriptor)) {
            ok = false;
            break;
          }
          const entryKey = losslessValueKey(descriptor.value, cache);
          if (entryKey === null) {
            ok = false;
            break;
          }
          entries.push(`${JSON.stringify(key)}:${entryKey}`);
        }
        if (ok) result = `{${entries.join(',')}}`;
      }
    }
  }

  if (cache) cache.set(objectValue, result);
  return result;
};
