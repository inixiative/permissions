import { fieldOf } from '@inixiative/field-map';
import { type Condition, declaredEnumValues, Operator } from '@inixiative/json-rules';
import { ownerRelationOf } from './relations';
import { resolvedSchemaMap } from './resolvedSchemaMap';
import { axisOf } from './resourceNames';
import type { SchemaMap } from './schemaMap';
import { suppliedModelAt } from './supplied';
import type { ActionRule } from './types';

/**
 * The standard shape of a polymorphic check (Aron 2026-11-19, R-2026-11-19-15): fan out over the
 * kinds, each branch checking its own kind before anything else, every rule positive, and every
 * match against another read checked with `exists` beside it (R-2026-11-21-07).
 */

/** A branch of a fan-out: the rule a kind must also meet, or `true` when its kind check is all. */
export type KindBranch = ActionRule;

const exists = (field: string): Condition => ({ field, operator: Operator.exists });

// A literal kind fails on a missing value on its own, so it needs no exists.
const kindCheck = (field: string, kinds: readonly string[]): ActionRule => {
  if (kinds.length === 0) throw new Error(`a kind check on \`${field}\` names no kind`);
  return {
    rule:
      kinds.length === 1
        ? { field, operator: Operator.equals, value: kinds[0] }
        : { field, operator: Operator.in, value: [...kinds] },
  };
};

const branchOf = (check: ActionRule, rule: KindBranch): ActionRule =>
  rule === true ? check : { all: [check, rule] };

/** `field` equals what `path` reads, with `field` checked to exist first, since two missing values match (`ownerId` is `actor:User.id`). */
export const ruleFieldEqualsPath = (field: string, path: string): ActionRule => ({
  rule: { all: [exists(field), { field, operator: Operator.equals, path }] },
});

/** `field` equals a literal non-null value; a literal fails on a missing value on its own, so it holds no `exists`. */
export const ruleFieldEqualsValue = (
  field: string,
  value: string | number | boolean,
): ActionRule => ({
  rule: { field, operator: Operator.equals, value },
});

/**
 * The rule builders, each reading its kinds and their relations from the three tables it is given so no app restates
 * them. A side is a resource (`fieldMaps`) and its polymorphic axis (`polymorphismRegistries`), or a supplied
 * model (the far end of a supplied bridge in `bridges`) and one of
 * its enum fields (`'actor:Acting'`, `'model'`), whose values are its kinds.
 */
export const makeKindRules = <R extends string = string>({
  fieldMaps,
  polymorphismRegistries,
  bridges,
}: Pick<SchemaMap, 'fieldMaps' | 'polymorphismRegistries' | 'bridges'>) => {
  // why: the rules are built from these tables, so no schema map exists yet for the readers to take
  const schemaMap = resolvedSchemaMap({
    fieldMaps,
    polymorphismRegistries,
    bridges,
    permissions: {},
  });
  const kindsOf = (side: string, field: string): string[] => {
    const supplied = suppliedModelAt(schemaMap, side);
    if (supplied) {
      const entry = fieldOf(supplied.fieldMap, supplied.modelName, field);
      const values =
        entry?.kind === 'enum' ? declaredEnumValues(entry, supplied.fieldMap.enums) : undefined;
      if (!values) throw new Error(`\`${side}.${field}\` is not an enum field of a supplied model`);
      return [...values];
    }
    const axis = axisOf(schemaMap, side as R, field);
    if (!axis)
      throw new Error(`\`${side}\` has no polymorphic axis \`${field}\` in polymorphismRegistries`);
    return Object.keys(axis.fkMap);
  };
  const declared = (side: string, field: string, kinds: readonly string[]) => {
    const known = kindsOf(side, field);
    for (const kind of kinds)
      if (!known.includes(kind)) throw new Error(`\`${side}.${field}\` has no kind \`${kind}\``);
  };
  // A supplied side is read at its key; a resource's at `at`, the path from the row the rule is on.
  const read = (side: string, field: string, at: string) =>
    suppliedModelAt(schemaMap, side) ? `${side}.${field}` : `${at}${field}`;

  return {
    /** The side's kind is one of `kinds`. */
    ruleKindIsOneOf: (
      side: string,
      field: string,
      kinds: readonly string[],
      at = '',
    ): ActionRule => {
      declared(side, field, kinds);
      return kindCheck(read(side, field, at), kinds);
    },

    /** A fan-out over a side's kinds: one branch per kind given, each checking its own kind first.
     *  A kind left out has no branch and denies. */
    ruleForEachKind: (
      side: string,
      field: string,
      branches: Partial<Record<string, KindBranch>>,
      at = '',
    ): ActionRule => {
      const kinds = Object.keys(branches);
      declared(side, field, kinds);
      return {
        any: kinds.map((kind) =>
          branchOf(kindCheck(read(side, field, at), [kind]), branches[kind] as KindBranch),
        ),
      };
    },

    /** The same action through each kind's own relation (the registry's foreign key for that kind),
     *  every kind of a resource's axis unless `kinds` narrows it; a kind with no relation is left out. */
    ruleActionThroughEachKind: (
      resource: R,
      axisField: string,
      action: string,
      kinds: readonly string[] = kindsOf(resource, axisField),
      at = '',
    ): ActionRule => {
      declared(resource, axisField, kinds);
      const branches = kinds.flatMap((kind) => {
        const rel = ownerRelationOf(schemaMap, resource, axisField, kind);
        return rel
          ? [branchOf(kindCheck(`${at}${axisField}`, [kind]), { rel: `${at}${rel}`, action })]
          : [];
      });
      if (branches.length === 0)
        throw new Error(
          `\`${resource}.${axisField}\` has no kind with a relation among ${kinds.join(', ')}`,
        );
      return { any: branches };
    },
  };
};

export type KindRules = ReturnType<typeof makeKindRules>;
