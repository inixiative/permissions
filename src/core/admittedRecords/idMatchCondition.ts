import { hasColumn } from '@inixiative/field-map';
import { type Condition, Operator } from '@inixiative/json-rules';
import { isSafeBigInt } from '../reflectCondition';
import { ReflectionRefusal } from '../reflectionErrors';
import { fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';

/**
 * Build an exact id-match condition for `ids` on `resource`'s `idField`, parsing string grant/anchor
 * ids to match the column's declared type (`String`, `Int`, safe `BigInt`, or enum).
 */
export const idMatchCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  idField: string,
  ids: readonly string[],
  path: string,
): Condition => {
  const field = fieldOfResource(schemaMap, resource, idField);
  if (!field || !hasColumn(field) || field.isList) return false;
  const nonEmpty = ids.filter((id) => id !== '');
  if (nonEmpty.length === 0) return false;
  const parsed: (string | number | bigint)[] = [];
  const seen = new Set<string | number | bigint>();
  for (const id of nonEmpty) {
    let value: string | number | bigint | undefined;
    if (field.kind === 'enum' || field.type === 'String') {
      value = id;
    } else if (field.type === 'Int') {
      const parsedNumber = Number(id);
      if (Number.isSafeInteger(parsedNumber) && String(parsedNumber) === id) value = parsedNumber;
    } else if (field.type === 'BigInt') {
      if (/^-?\d+$/.test(id)) {
        const parsedBigInt = BigInt(id);
        if (String(parsedBigInt) === id) {
          if (!isSafeBigInt(parsedBigInt))
            throw new ReflectionRefusal(
              'unsupported_condition',
              path,
              `BigInt id \`${id}\` on \`${resource}.${idField}\` exceeds the safe integer range`,
            );
          value = parsedBigInt;
        }
      }
    } else {
      throw new ReflectionRefusal(
        'unsupported_condition',
        path,
        `id column \`${resource}.${idField}\` of type \`${field.type}\` cannot be reflected statically`,
      );
    }
    if (value !== undefined && !seen.has(value)) {
      seen.add(value);
      parsed.push(value);
    }
  }
  if (parsed.length === 0) return false;
  if (parsed.length === 1)
    return {
      field: idField,
      operator: Operator.equals,
      value: parsed[0],
      caseInsensitive: false,
    } as Condition;
  return {
    field: idField,
    operator: Operator.in,
    value: parsed,
    caseInsensitive: false,
  } as Condition;
};
