const arrayKey = (value: unknown[], keyCache: WeakMap<object, string | null>): string | null => {
  // Reject sparse arrays, annotated arrays (extra own keys beyond 0..length-1 and length),
  // and non-enumerable or accessor element descriptors.
  if (Reflect.ownKeys(value).length !== value.length + 1) return null;
  const items: string[] = [];
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i);
    if (!descriptor?.enumerable || !('value' in descriptor)) return null;
    const itemKey = canonicalKey(descriptor.value, keyCache);
    if (itemKey === null) return null;
    items.push(itemKey);
  }
  return `[${items.join(',')}]`;
};

const plainObjectKey = (
  value: Record<string, unknown>,
  keyCache: WeakMap<object, string | null>,
): string | null => {
  const keys = Object.keys(value);
  if (Reflect.ownKeys(value).length !== keys.length) return null;
  if (Object.prototype.toString.call(value) !== '[object Object]') return null;
  keys.sort();
  const entries: string[] = [];
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) return null;
    const entryKey = canonicalKey(descriptor.value, keyCache);
    if (entryKey === null) return null;
    entries.push(`${JSON.stringify(key)}:${entryKey}`);
  }
  return `{${entries.join(',')}}`;
};

const regExpKey = (value: RegExp): string | null => {
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (key !== 'lastIndex' || !descriptor || !('value' in descriptor)) return null;
  }
  if (Object.prototype.toString.call(value) !== '[object RegExp]') return null;
  return `regex:${JSON.stringify(value.source)}:${value.flags}`;
};

const dateKey = (value: Date): string | null => {
  if (Reflect.ownKeys(value).length !== 0) return null;
  if (Object.prototype.toString.call(value) !== '[object Date]') return null;
  return Number.isNaN(value.getTime()) ? 'date:NaN' : `date:${value.toISOString()}`;
};

/**
 * Deterministic structural key for plain JSON-like values (plus genuine Date, RegExp, BigInt).
 * Returns `null` for any non-plain, cyclic, or poisoned value (custom prototypes, builtin
 * subclasses, `Object.create(Date.prototype)` / `RegExp.prototype`, sparse or annotated arrays,
 * getters, or non-enumerable/symbol properties) so callers fall back without grouping or deduping.
 */
export const canonicalKey = (
  value: unknown,
  keyCache: WeakMap<object, string | null>,
): string | null => {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  const kind = typeof value;
  if (kind === 'string' || kind === 'boolean') return `${kind}:${JSON.stringify(value)}`;
  if (kind === 'number') return `number:${Object.is(value, -0) ? '-0' : String(value)}`;
  if (kind === 'bigint') return `bigint:${value.toString()}`;
  if (kind !== 'object') return null;

  const objectValue = value as object;
  const cached = keyCache.get(objectValue);
  if (cached !== undefined) return cached;

  // Mark in-progress as `null` so cyclic graphs fail closed instead of recursing infinitely.
  keyCache.set(objectValue, null);
  const prototype = Object.getPrototypeOf(value);
  let result: string | null = null;
  if (prototype === Date.prototype) {
    result = dateKey(value as Date);
  } else if (prototype === RegExp.prototype) {
    result = regExpKey(value as RegExp);
  } else if (Array.isArray(value) && prototype === Array.prototype) {
    result = arrayKey(value, keyCache);
  } else if (prototype === Object.prototype || prototype === null) {
    result = plainObjectKey(value as Record<string, unknown>, keyCache);
  }

  keyCache.set(objectValue, result);
  return result;
};
