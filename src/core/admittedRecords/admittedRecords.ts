import { type Condition, simplifyCondition } from '@inixiative/json-rules';
import { assertAdditionalRulesSource, snapshotRowRuleShapes } from '../additionalRules';
import { withExactStrings } from '../exactStrings';
import { idField } from '../recordId';
import type { InvalidStoredRule } from '../reflectionErrors';
import type { SchemaMap } from '../schemaMap';
import { bridgesBetweenSuppliedMaps, dictionaryOnceOver } from '../supplied';
import type { ActionRule, AdditionalRules, CheckOptions, PermixLike, Row } from '../types';
import { makeCheckedMap } from '../walker';
import { reflectRule } from './reflectRecords';

export type AdmittedRecordsOptions<R extends string = string> = CheckOptions<R> & {
  /**
   * Called (at most once per invalid rule per reflection call) when a stored rule from
   * `rowRuleShapes` or `additionalRules` fails `validateActionRule`. When provided, that single
   * invalid rule is quarantined (treated as `false`, fail-closed) instead of throwing — note that
   * `makeRebacCheck` throws on such a row, while valid-but-unreflectable rules (such as a relation
   * cycle) still throw `ReflectionRefusal`.
   */
  onInvalidStoredRule?: (info: InvalidStoredRule) => void;
};

/**
 * What `admittedRecords` evaluates against: the `resource` without a record, plus optional supplied
 * `bridgeData`, per-call `additionalRules`, and optional distinct `rowRuleShapes` for resources that
 * carry a per-row `permissionRules` column.
 */
export type AdmittedRecordsSubject<R extends string = string> = {
  resource: R;
  bridgeData?: Record<string, Row[]>;
  additionalRules?: AdditionalRules<R>;
  /**
   * Every distinct stored `permissionRules` JSON value present for each resource that carries a
   * per-row `permissionRules` column (e.g. from `SELECT DISTINCT`). Omitting a
   * `permissionRules`-bearing resource fails closed (`ReflectionRefusal('row_permission_rules')`).
   * Passing `[]` declares that no rows currently carry stored rules.
   */
  rowRuleShapes?: Partial<Record<R, readonly Record<string, ActionRule>[]>>;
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
 * `toPrisma` (and `toWhereSql` when no whole-Json `rowRuleShapes` guard is emitted) — or throws
 * {@link ReflectionRefusal} when the exact admitted record set cannot be represented statically.
 */
export const makeRebacAdmittedRecords = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules, onInvalidStoredRule }: AdmittedRecordsOptions<R> = {},
): RebacAdmittedRecords<R> => {
  assertAdditionalRulesSource(additionalRules);
  const checkMap = makeCheckedMap(schemaMap);
  return (permix, subject, actionOrRule) => {
    assertAdditionalRulesSource(subject.additionalRules);
    const rowRuleShapes = snapshotRowRuleShapes(subject.rowRuleShapes);
    const resolved = checkMap(subject.resource, actionOrRule);
    const suppliedDictionary = dictionaryOnceOver(
      bridgesBetweenSuppliedMaps(resolved),
      subject.bridgeData,
    );
    return withExactStrings(() =>
      simplifyCondition(
        reflectRule(
          {
            schemaMap: resolved,
            idField: idField(),
            ...(subject.bridgeData ? { bridgeData: subject.bridgeData } : {}),
            suppliedDictionary,
            additionalRuleSources: [additionalRules, subject.additionalRules],
            ...(rowRuleShapes ? { rowRuleShapes } : {}),
            ...(onInvalidStoredRule ? { onInvalidStoredRule } : {}),
            reportedInvalidRules: new Set(),
            suppliedRows: new Map(),
            pinnedRowShapes: new Map(),
            reflectedActions: new Map(),
            prefixedConditions: new WeakMap(),
            whereKeys: new WeakMap(),
            activeRecursion: new Set(),
            activeAtHop: new Set(),
            ownerHopCutoffs: 0,
          },
          permix,
          subject.resource,
          actionOrRule,
          { hopPath: '' },
        ),
      ),
    );
  };
};
