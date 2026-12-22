import { type Condition, Operator, validateRule } from '@inixiative/json-rules';
import { permissionRuleOptions } from './permissionRuleOptions';

const exactKeys = new Set(['field', 'operator', 'value']);

export type Leaf = { field: string; operator: string; value: unknown };

const isLiteralLeaf = (rule: unknown): rule is Leaf =>
  typeof rule === 'object' &&
  rule !== null &&
  typeof (rule as Leaf).field === 'string' &&
  typeof (rule as Leaf).operator === 'string' &&
  'value' in rule &&
  Object.keys(rule).every((key) => exactKeys.has(key));

export const isExclusion = (rule: unknown): rule is Leaf & Condition =>
  isLiteralLeaf(rule) && (rule.operator === Operator.notEquals || rule.operator === Operator.notIn);

/** A `where`'s conjuncts: the members of its one top-level `all`, or the condition alone. */
export const conjuncts = (where: Condition | null | undefined): unknown[] => {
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

const isScalarLiteral = (value: unknown) =>
  typeof value === 'string' || typeof value === 'boolean' || Number.isFinite(value);

/** Only a literal exclusion beside its own exists may narrow an otherwise positive where. */
export const validateEntitlementWhere = (where: Condition) => {
  const parts = conjuncts(where);
  const options = permissionRuleOptions();
  if (!parts.some(isExclusion)) return validateRule(where, options);
  const shape = validateRule(where);
  if (!shape.ok) return shape;

  const guarded = new Set<string>();
  for (const part of parts) {
    if (
      part &&
      typeof part === 'object' &&
      'operator' in part &&
      part.operator === Operator.exists &&
      'field' in part &&
      typeof part.field === 'string' &&
      Object.keys(part).length === 2
    )
      guarded.add(part.field);
  }
  // why: keep every index for diagnostics and every guard for the other positive conditions
  const all = parts.map((part) => {
    if (!isExclusion(part) || !guarded.has(part.field)) return part;
    const { operator, value } = part;
    const literal =
      operator === Operator.notEquals
        ? isScalarLiteral(value)
        : Array.isArray(value) && value.length > 0 && Array.from(value).every(isScalarLiteral);
    return literal ? true : part;
  });
  return validateRule({ all }, options);
};
