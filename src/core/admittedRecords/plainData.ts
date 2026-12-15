/** Verify an object carries only plain, enumerable own data properties within `isAllowedKey`
 * (no prototype pollution keys, symbol keys, hidden non-enumerable keys, or getters/setters).
 */
export const isPlainDataObject = (
  object: object,
  isAllowedKey: (key: string) => boolean,
): boolean => {
  if (Object.getOwnPropertySymbols(object).length > 0) return false;
  for (const key of Object.getOwnPropertyNames(object)) {
    if (!isAllowedKey(key)) return false;
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    if (!descriptor?.enumerable || !('value' in descriptor)) return false;
  }
  return true;
};

/** Verify an array is dense and holds only plain data elements (no sparse holes or getters). */
export const isPlainDataArray = (value: unknown): value is readonly unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(value, i);
    if (!descriptor || !('value' in descriptor)) return false;
  }
  return true;
};

/** Verify an array is a non-empty plain data array whose elements are all strings. */
export const isPlainStringArray = (value: unknown): value is readonly string[] =>
  isPlainDataArray(value) && value.length > 0 && value.every((item) => typeof item === 'string');
