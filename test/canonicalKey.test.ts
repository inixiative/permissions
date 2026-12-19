import { describe, expect, test } from 'bun:test';
import { canonicalKey } from '../src/core/canonicalKey';

describe('canonicalKey', () => {
  test('keys primitives, sorted plain objects, arrays, Dates, RegExps, and BigInts deterministically', () => {
    const cache = new WeakMap<object, string | null>();
    expect(canonicalKey(null, cache)).toBe('null');
    expect(canonicalKey(undefined, cache)).toBe('undefined');
    expect(canonicalKey(0, cache)).not.toBe(canonicalKey(-0, cache));
    expect(canonicalKey(Number.NaN, cache)).toBe('number:NaN');
    expect(canonicalKey(Number.POSITIVE_INFINITY, cache)).toBe('number:Infinity');
    expect(canonicalKey(10n, cache)).toBe('bigint:10');
    expect(canonicalKey({ b: 1, a: 2 }, cache)).toBe(canonicalKey({ a: 2, b: 1 }, cache));
    expect(canonicalKey(Object.create(null), cache)).toBe(canonicalKey({}, cache));
    expect(canonicalKey(new Date('2026-01-01T00:00:00.000Z'), cache)).toBe(
      'date:2026-01-01T00:00:00.000Z',
    );
    expect(canonicalKey(new Date(Number.NaN), cache)).toBe('date:NaN');
    expect(canonicalKey(/abc/i, cache)).toBe('regex:"abc":i');
    expect(canonicalKey(/abc/i, cache)).not.toBe(canonicalKey(/def/i, cache));
  });

  test('fails closed (returns null) on custom prototypes, builtin subclasses, fake prototypes, sparse/annotated arrays, getters, symbols, and cycles', () => {
    const cache = new WeakMap<object, string | null>();

    // Custom prototype carrying `constructor: Object` (which lodash isPlainObject accepts)
    const customProto = Object.setPrototypeOf(
      { field: 'title' },
      { constructor: Object, caseInsensitive: true },
    );
    expect(canonicalKey(customProto, cache)).toBeNull();

    // Uninitialized builtin prototypes and reparented builtins must return null, never throw or collide with {}
    expect(canonicalKey(Object.create(Date.prototype), cache)).toBeNull();
    expect(canonicalKey(Object.create(RegExp.prototype), cache)).toBeNull();
    expect(canonicalKey(Object.setPrototypeOf(new Date(0), Object.prototype), cache)).toBeNull();
    expect(canonicalKey(Object.setPrototypeOf(new Date(0), null), cache)).toBeNull();
    expect(canonicalKey(Object.setPrototypeOf(new Number(42), Object.prototype), cache)).toBeNull();
    expect(
      canonicalKey(Object.setPrototypeOf(new Boolean(true), Object.prototype), cache),
    ).toBeNull();

    // Subclasses of Date, RegExp, and Array
    class SubDate extends Date {}
    class SubRegExp extends RegExp {}
    class SubArray extends Array {}
    expect(canonicalKey(new SubDate(0), cache)).toBeNull();
    expect(canonicalKey(new SubRegExp('abc'), cache)).toBeNull();
    const subArr = new SubArray();
    subArr.push(1, 2);
    expect(canonicalKey(subArr, cache)).toBeNull();

    // Sparse and annotated arrays
    // biome-ignore lint/suspicious/noSparseArray: intentional sparse array test
    const sparse = [1, , 3];
    expect(canonicalKey(sparse, cache)).toBeNull();
    const annotated = Object.assign([1, 2], { extra: true });
    expect(canonicalKey(annotated, cache)).toBeNull();

    // Getters, symbol keys, and cycles
    const withGetter = Object.defineProperty({}, 'x', { enumerable: true, get: () => 1 });
    expect(canonicalKey(withGetter, cache)).toBeNull();
    expect(canonicalKey({ [Symbol('k')]: 1 }, cache)).toBeNull();

    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(canonicalKey(cyclic, cache)).toBeNull();
  });
});
