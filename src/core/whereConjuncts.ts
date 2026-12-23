import { type Condition, Operator } from '@inixiative/json-rules';

const exactKeys = new Set(['field', 'operator', 'value']);

export type Leaf = { field: string; operator: string; value: unknown };

const isLiteralLeaf = (rule: unknown): rule is Leaf =>
  typeof rule === 'object' &&
  rule !== null &&
  typeof (rule as Leaf).field === 'string' &&
  typeof (rule as Leaf).operator === 'string' &&
  'value' in rule &&
  Object.keys(rule).every((key) => exactKeys.has(key));

/** A literal exclusion, without the `coerceType` an editor stamps on what it saves; else null. */
export const exclusionOf = (rule: unknown): (Leaf & Condition) | null => {
  if (typeof rule !== 'object' || rule === null) return null;
  const { coerceType: _stamp, ...leaf } = rule as Leaf & { coerceType?: unknown };
  return isLiteralLeaf(leaf) &&
    (leaf.operator === Operator.notEquals || leaf.operator === Operator.notIn)
    ? (leaf as Leaf & Condition)
    : null;
};

/** A `where`'s conjuncts: the members of its one top-level `all`, or the condition alone. */
export const conjuncts = (where: unknown): unknown[] => {
  if (where == null) return [];
  if (
    typeof where === 'object' &&
    'all' in where &&
    Array.isArray(where.all) &&
    Object.keys(where).length === 1
  )
    return where.all;
  return [where];
};

/** The conjuncts of a `where` that are a plain `field operator value` on the record. */
export const rootLeaves = (where: Condition | undefined): Leaf[] =>
  conjuncts(where).filter(isLiteralLeaf);
