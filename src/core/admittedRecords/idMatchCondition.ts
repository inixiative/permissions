import { hasColumn } from '@inixiative/field-map';
import { type Condition, Operator } from '@inixiative/json-rules';
import { ReflectionRefusal } from '../reflectionErrors';
import { fieldOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';

const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

type IdValue = string | number | bigint;

const idParserFor = (
  field: ReturnType<typeof fieldOfResource>,
  resource: string,
  idField: string,
  path: string,
): ((id: string) => IdValue | undefined) | null => {
  if (!field || !hasColumn(field) || field.isList) return null;
  if (field.kind === 'enum' || field.type === 'String') return (id) => id;
  if (field.type === 'Int')
    return (id) => {
      const value = Number(id);
      return Number.isSafeInteger(value) && String(value) === id ? value : undefined;
    };
  if (field.type === 'BigInt')
    return (id) => {
      if (!/^-?\d+$/.test(id)) return undefined;
      const value = BigInt(id);
      if (String(value) !== id) return undefined;
      if (value > MAX_SAFE_BIGINT || value < -MAX_SAFE_BIGINT)
        throw new ReflectionRefusal(
          'unsupported_condition',
          path,
          `BigInt id \`${id}\` on \`${resource}.${idField}\` exceeds the safe integer range`,
        );
      return value;
    };
  throw new ReflectionRefusal(
    'unsupported_condition',
    path,
    `id column \`${resource}.${idField}\` of type \`${field.type}\` cannot be reflected statically`,
  );
};

/**
 * Build an exact id-match condition (`equals` / `in`) for string grant/anchor `ids` on `resource`'s
 * `idField`, parsing canonical values to match the column's declared type (`String`, `Int`, safe
 * `BigInt`, or enum) because `permix` keys every grant and anchor by string.
 */
export const idMatchCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  idField: string,
  ids: readonly string[],
  path: string,
): Condition => {
  const nonEmpty = ids.filter((id) => id !== '');
  if (nonEmpty.length === 0) return false;
  const parse = idParserFor(fieldOfResource(schemaMap, resource, idField), resource, idField, path);
  if (!parse) return false;
  const values = [
    ...new Set(
      nonEmpty.flatMap((id) => {
        const value = parse(id);
        return value === undefined ? [] : [value];
      }),
    ),
  ];
  if (values.length === 0) return false;
  return {
    field: idField,
    operator: values.length === 1 ? Operator.equals : Operator.in,
    value: values.length === 1 ? values[0] : values,
    caseInsensitive: false,
  } as Condition;
};
