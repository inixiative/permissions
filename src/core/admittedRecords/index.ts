import type { Condition } from '@inixiative/json-rules';
import { assertAdditionalRulesSource } from '../additionalRules';
import { withExactStrings } from '../exactStrings';
import { idField } from '../recordId';
import type { SchemaMap } from '../schemaMap';
import { bridgesBetweenSuppliedMaps, dictionaryOnceOver } from '../supplied';
import type { ActionRule, AdditionalRules, CheckOptions, PermixLike, Row } from '../types';
import { makeCheckedMap } from '../walker';
import { reflectRule } from './reflectRecords';

export { ReflectionRefusal, type ReflectionRefusalCode } from './errors';

/** What `admittedRecords` evaluates against: the `resource` without a record, plus optional supplied `bridgeData` and per-call `additionalRules`. */
export type AdmittedRecordsSubject<R extends string = string> = {
  resource: R;
  bridgeData?: Record<string, Row[]>;
  additionalRules?: AdditionalRules<R>;
};

export type RebacAdmittedRecords<R extends string = string> = (
  permix: PermixLike,
  subject: AdmittedRecordsSubject<R>,
  actionOrRule: ActionRule,
) => Condition;

/**
 * Build the exact admitted-record reflector over the app's schema map.
 *
 * Returns a `json-rules` `Condition` whose truth on any hydrated record of `subject.resource`
 * matches `makeRebacCheck(schemaMap)(permix, { ...subject, record }, actionOrRule)` — ready for
 * `toPrisma` or `toWhereSql` — or throws {@link ReflectionRefusal} when the exact admitted record
 * set cannot be represented statically.
 */
export const makeRebacAdmittedRecords = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: CheckOptions<R> = {},
): RebacAdmittedRecords<R> => {
  assertAdditionalRulesSource(additionalRules);
  const checkMap = makeCheckedMap(schemaMap);
  return (permix, subject, actionOrRule) => {
    assertAdditionalRulesSource(subject.additionalRules);
    const resolved = checkMap(subject.resource, actionOrRule);
    const suppliedDictionary = dictionaryOnceOver(
      bridgesBetweenSuppliedMaps(resolved),
      subject.bridgeData,
    );
    return withExactStrings(() =>
      reflectRule(
        {
          schemaMap: resolved,
          idField: idField(),
          ...(subject.bridgeData ? { bridgeData: subject.bridgeData } : {}),
          suppliedDictionary,
          additionalRuleSources: [additionalRules, subject.additionalRules],
          suppliedRows: new Map(),
          activeRecursion: new Set(),
          activeAtHop: new Set(),
        },
        permix,
        subject.resource,
        actionOrRule,
        { hopPath: '' },
      ),
    );
  };
};
