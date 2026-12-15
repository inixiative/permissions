import { assertAdditionalRulesSource } from './additionalRules';
import type { Algebra } from './algebra';
import { evaluate, startOneCheck, type WalkLeaves } from './evaluate';
import { withExactStrings } from './exactStrings';
import { answerOnce, freezeThenJudgeOnce } from './freezeThenJudgeOnce';
import { idField } from './recordId';
import { indexMap } from './relations';
import { resolvedSchemaMap } from './resolvedSchemaMap';
import { whyNameIsNoModel } from './resourceNames';
import { issuesForRuleReadsOutsideLens } from './ruleReads';
import type { ResolvedSchemaMap, SchemaMap } from './schemaMap';
import { problemsOfBridges, problemsOfMapNames } from './schemaMapProblems';
import {
  bridgesBetweenSuppliedMaps,
  bridgesWalkedFromRecords,
  dictionaryOnceOver,
} from './supplied';
import type { ActionRule, AdditionalRules, PermixLike, Row, Subject } from './types';
import { validateActionRule } from './validateActionRule';
import { schemaIssuesRefusedOnFirstUse, schemaRuleIssues } from './validateSchemaMap';

const refuse = (what: string) => {
  throw new Error(
    `${what} is not a well-formed positive rule: a rule names what the record carries, so negations, and null checks without an exists on their row's key, are refused on every check (run validateSchemaMap)`,
  );
};

const outsideLens = ({ path, message }: { path: string; message: string }) => {
  throw new Error(`\`${path}\`: ${message} (run validateSchemaMap)`);
};

// why: a negated rule, or a read outside the lens, answers on what nothing loaded; the rules and bridges are frozen so the answer holds, the field maps are the app's and are not
const assertMap = (schemaMap: ResolvedSchemaMap) =>
  freezeThenJudgeOnce(schemaMap.permissions, schemaMap, () => {
    const { declaredBridges } = schemaMap;
    if (declaredBridges) freezeThenJudgeOnce(declaredBridges, schemaMap, () => true);
    const [nameProblem] = problemsOfMapNames(schemaMap);
    if (nameProblem) throw new Error(nameProblem);
    const [bridge] = problemsOfBridges(schemaMap);
    if (bridge) throw new Error(`${bridge} (run validateSchemaMap)`);
    const [negated] = schemaRuleIssues(schemaMap);
    if (negated) refuse(`\`${negated.path}\``);
    const [outside] = schemaIssuesRefusedOnFirstUse(schemaMap);
    if (outside) outsideLens(outside);
    return true;
  });

/**
 * Shared map setup and per-call validation for `makeWalker` and `makeRebacAdmittedRecords`:
 * validates map names & annotations on creation, and on each call resolves, freezes/judges the map
 * once, validates the resource name, and freezes/judges any inline rule object once per resource.
 */
export const makeCheckedMap = <R extends string>(declared: SchemaMap<R>) => {
  const whenMade = resolvedSchemaMap(declared);
  const [nameProblem] = problemsOfMapNames(whenMade);
  if (nameProblem) throw new Error(nameProblem);
  indexMap(whenMade);
  // why: an inline rule passed again as the same object is judged once (and frozen); a fresh literal each call is judged each time
  const inlineKeys = new WeakMap<object, Map<string, object>>();
  const inlineKey = (permissions: object, resource: string): object =>
    answerOnce(inlineKeys, permissions, resource, () => ({}));
  return (resource: R, actionOrRule: ActionRule): ResolvedSchemaMap<R> => {
    // why: resolved on each call, so a check made before the app replaced its rules follows the new ones
    const schemaMap = resolvedSchemaMap(declared);
    const why = whyNameIsNoModel(schemaMap, resource);
    if (why) throw new Error(why);
    assertMap(schemaMap);
    if (typeof actionOrRule === 'object' && actionOrRule !== null)
      freezeThenJudgeOnce(actionOrRule, inlineKey(schemaMap.permissions, resource), () => {
        if (!validateActionRule(actionOrRule).ok) refuse('the rule asked');
        const [outside] = issuesForRuleReadsOutsideLens(schemaMap, resource, actionOrRule);
        if (outside) outsideLens(outside);
        return true;
      });
    return schemaMap;
  };
};

export const makeWalker = <R extends string, T>(
  declared: SchemaMap<R>,
  algebra: Algebra<T>,
  ignoreWheres = false,
  additionalRules?: AdditionalRules<R>,
) => {
  assertAdditionalRulesSource(additionalRules);
  const checkMap = makeCheckedMap(declared);
  return (
    permix: PermixLike,
    subject: Subject<R>,
    actionOrRule: ActionRule,
    options?: { above?: ReadonlySet<Row>; leaves?: WalkLeaves<R, T> },
  ): T => {
    assertAdditionalRulesSource(subject.additionalRules);
    const schemaMap = checkMap(subject.resource, actionOrRule);
    const record = subject.record;
    const bridgeDictionary = dictionaryOnceOver(
      bridgesWalkedFromRecords(schemaMap),
      subject.bridgeData,
    );
    const suppliedDictionary = dictionaryOnceOver(
      bridgesBetweenSuppliedMaps(schemaMap),
      subject.bridgeData,
    );
    const additionalRuleSources = [additionalRules, subject.additionalRules];
    return withExactStrings(() =>
      evaluate(
        {
          schemaMap,
          bridgeDictionary,
          suppliedDictionary,
          ...(subject.bridgeData ? { bridgeData: subject.bridgeData } : {}),
          algebra,
          ...(options?.leaves ? { leaves: options.leaves } : {}),
          ignoreWheres,
          additionalRuleSources,
          idField: idField(),
          oneCheck: startOneCheck(),
          ...(options?.above ? { above: options.above } : {}),
        },
        permix,
        subject.resource,
        record,
        actionOrRule,
        new Map(),
      ),
    );
  };
};
