import type { Condition } from '@inixiative/json-rules';
import type { Algebra } from './algebra';
import type { ActionRule, ListCheck, RelationCheck } from './types';

type Interpretation<T> = {
  algebra: Pick<Algebra<T>, 'unit' | 'none'>;
  group: (kind: 'any' | 'all', rules: ActionRule[]) => T;
  action: (name: string) => T;
  related: (rule: RelationCheck) => T;
  item: (rule: ListCheck) => T;
  condition: (rule: Condition) => T;
};

/** One dispatch for concrete and symbolic checks. The algebra decides which branches to visit. */
export const interpretRule = <T>(rule: ActionRule, read: Interpretation<T>): T => {
  if (rule == null || rule === false) return read.algebra.none;
  if (rule === true) return read.algebra.unit;
  if (typeof rule === 'string') return read.action(rule);
  if ('arrayOperator' in rule) return read.item(rule);
  if ('rel' in rule) return read.related(rule);
  if ('rule' in rule) return read.condition(rule.rule);
  if ('any' in rule) return read.group('any', rule.any);
  if ('all' in rule) return read.group('all', rule.all);
  rule satisfies never;
  return read.algebra.none;
};
