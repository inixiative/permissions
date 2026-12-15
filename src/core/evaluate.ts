import { own } from '@inixiative/field-map';
import {
  type BridgeDictionary,
  type Condition,
  check as checkRule,
  pathSegments,
  readOwnPath,
} from '@inixiative/json-rules';
import { isNil, isPlainObject } from 'lodash-es';
import {
  additionalRuleMapsFor,
  assertStoredActionRule,
  validatedAdditionalRulesFor,
} from './additionalRules';
import type { Algebra } from './algebra';
import { bridgeHop, lookupFar } from './bridgeHop';
import { entitled } from './entitled';
import { answerOnce } from './freezeThenJudgeOnce';
import { permixId, rowId } from './identity';
import {
  lensesAtRow,
  type PositionUnderListItem,
  walkListPath,
  whyRelationPathCannotBeWalked,
  withoutOuterScope,
} from './lens';
import { recordId } from './recordId';
import { relationOf } from './relations';
import { identityKeyOfRow } from './rowKeys';
import type { ResolvedSchemaMap } from './schemaMap';
import { checkListItemRule } from './scopeToCurrentElement';
import { bridgesWalkedFromRecords, recordWithSuppliedData, suppliedModelAt } from './supplied';
import type { ActionRule, AdditionalRules, ListCheck, PermixLike, Row } from './types';

/** Optional leaf overrides for walks that reflect rather than decide (e.g. `makeRebacAdmittedActors`). */
export type WalkLeaves<R extends string, T> = {
  grant?: (walk: Walk<R, T>, resource: R, record: Row, action: string) => T;
  entitled?: (walk: Walk<R, T>, resource: R, record: Row, action: string) => T;
  rule?: (walk: Walk<R, T>, resource: R, record: Row, condition: Condition) => T;
  suppliedList?: (walk: Walk<R, T>, resource: R, record: Row, rule: ListCheck) => T;
};

// One walk: the app's schema map, the schema, the bridge dictionary built on first use, and how
// what it finds combines (a boolean for `check`, every admission for `paths`, a requirement for `admittedActors`).
export type Walk<R extends string, T = boolean> = {
  schemaMap: ResolvedSchemaMap<R>;
  bridgeDictionary: () => BridgeDictionary | undefined;
  /** The supplied maps' joined bridges' rows, indexed once per check. */
  suppliedDictionary: () => BridgeDictionary | undefined;
  /** The check's `bridgeData`: every bridge's rows, the supplied models' read by each `{ rule }`. */
  bridgeData?: Record<string, Row[]>;
  algebra: Algebra<T>;
  leaves?: WalkLeaves<R, T>;
  /** Declarative additional rule maps (options + per-call subject), ORed in beside each record's own `permissionRules`. */
  additionalRuleSources: readonly (AdditionalRules | undefined)[];
  /** The grant check's liveness walk: every entitlement `where` counts as holding. */
  ignoreWheres?: boolean;
  /**
   * The grant check's first pass: the hydrated rows above the granted record (`rowsAbove`). An
   * entitlement counts only at one of these rows, marked `grantsBelow`, without a `where`.
   */
  above?: ReadonlySet<Row>;
  /** The item's lens node once the walk has crossed a list: a missing column is unknown, a bridge denies, the first pass counts nothing. */
  under?: PositionUnderListItem;
  /** The outer record in scope for `$$.` inside a list arm's own `condition` (cleared on action or `{ rel }` hops). */
  outerRecord?: Row;
  /** The engine's id field, read once per check. */
  idField: string;
  /** Relation hops crossed on this path: a node met again after one is a data loop, which denies. */
  hops?: number;
  /** What this one check remembers; fresh for each check, shared by every copy of its walk. */
  oneCheck: WhatOneCheckRemembers<T>;
};

/** `footprint`: the answers its walk walked or reused; it holds while none of their keys, at any depth, is on the path. */
type RememberedAnswer<T> = {
  key: string;
  answer: T;
  footprint: RememberedAnswer<T>[] | undefined;
  checkedAt: number;
};

/** `answers`: by row object, then walk mode and node key, each kept only when no test in its walk found a node on the path. */
type WhatOneCheckRemembers<T = unknown> = {
  rowIds: WeakMap<Row, Map<string, string>>;
  rowRulesThatHold: WeakMap<Row, Map<string, boolean>>;
  additionalRulesThatHold: WeakMap<Row, Map<string, ActionRule[]>>;
  answers: WeakMap<Row, Map<string, RememberedAnswer<T>>> | undefined;
  nodesFoundOnPath: number;
  /** null at no hops, where nothing is kept; undefined until a node past a hop meets its first child. */
  footprintOfThisNode: RememberedAnswer<T>[] | undefined | null;
  footprintChecks: number;
};

export const startOneCheck = <T>(): WhatOneCheckRemembers<T> => ({
  rowIds: new WeakMap(),
  rowRulesThatHold: new WeakMap(),
  additionalRulesThatHold: new WeakMap(),
  answers: undefined,
  nodesFoundOnPath: 0,
  footprintOfThisNode: null,
  footprintChecks: 0,
});

/** A row's id on the walk, computed once per row and resource in one check. */
export const identifyRowOncePerCheck = <R extends string, T>(
  walk: Walk<R, T>,
  resource: string,
  record: Row,
): string =>
  answerOnce(walk.oneCheck.rowIds, record, resource, () =>
    rowId(record, identityKeyOfRow(walk.schemaMap, resource, record, walk.idField)),
  );

/** The nodes on the current path, each with the relation hops crossed when it was reached; a node leaves when its walk returns. */
export type Visited = Map<string, number>;

/** Whether node `key` is on the current path, counted on the check when it is. */
export const isNodeOnPath = <R extends string, T>(
  { oneCheck }: Walk<R, T>,
  visited: Visited,
  key: string,
): boolean => {
  if (!visited.has(key)) return false;
  oneCheck.nodesFoundOnPath++;
  return true;
};

const addToFootprint = <T>(oneCheck: WhatOneCheckRemembers<T>, answer: RememberedAnswer<T>) => {
  if (oneCheck.footprintOfThisNode) oneCheck.footprintOfThisNode.push(answer);
  else if (oneCheck.footprintOfThisNode === undefined) oneCheck.footprintOfThisNode = [answer];
};

const isFootprintOnPath = <T>(
  footprint: RememberedAnswer<T>[],
  visited: Visited,
  check: number,
): boolean => {
  for (const answer of footprint) {
    if (answer.checkedAt === check) continue;
    answer.checkedAt = check;
    if (visited.has(answer.key)) return true;
    if (answer.footprint && isFootprintOnPath(answer.footprint, visited, check)) return true;
  }
  return false;
};

const noRows: ReadonlySet<Row> = new Set();

// why: under a list item an answer depends on the lens position; in the first pass, on which rows are above
const modeOfWalk = <R extends string, T>({ above, under }: Walk<R, T>): string =>
  above === undefined && under === undefined
    ? ''
    : `${above === undefined ? '' : above === noRows ? 'no rows above' : 'rows above'}|${under ? `${under.list}:${under.prefix.join('.')}` : ''}|`;

export const evaluate = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  actionOrRule: ActionRule,
  visited: Visited,
): T => {
  const { algebra } = walk;
  if (permix.isSuperadmin?.()) return algebra.unit;
  if (isNil(actionOrRule)) return algebra.none; // null = terminal deny
  if (typeof actionOrRule === 'boolean') return actionOrRule ? algebra.unit : algebra.none;

  if (typeof actionOrRule === 'string')
    return walkAction(walk, permix, resource, record, actionOrRule, visited);
  return walkRule(walk, permix, resource, record, actionOrRule, visited);
};

const walkAction = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  actionOrRule: string,
  visited: Visited,
): T => {
  // Key by resource too: the same record object reached as a different resource (a self-join) is
  // a distinct node, not a cycle. Key by table too: an owner walk legitimately revisits the node.
  const key = `${permixId(permix)}:${identifyRowOncePerCheck(walk, resource, record)}:${resource}:${actionOrRule}`;
  const hops = walk.hops ?? 0;
  const { algebra, oneCheck } = walk;
  // permix holds the actor's directly-granted (role-derived) actions — a grant short-circuits.
  const granted = () =>
    walk.leaves?.grant
      ? walk.leaves.grant(walk, resource, record, actionOrRule)
      : permix.check(resource, actionOrRule, recordId(record, walk.idField))
        ? algebra.unit
        : algebra.none;
  // why: a loop with no hop is a schema naming itself (a bug, it throws); one through a hop is data, and denies
  if (isNodeOnPath(walk, visited, key))
    return algebra.any([
      granted,
      () => (visited.get(key) === hops ? algebra.loop(resource, actionOrRule) : algebra.none),
    ]);
  const walkRules = () => {
    visited.set(key, hops);
    // why: `$$.` outer scope is lexical to a list arm's own `condition` and never crosses an action boundary
    const actionWalk =
      walk.outerRecord !== undefined || walk.under?.outer !== undefined
        ? {
            ...walk,
            outerRecord: undefined,
            ...(walk.under ? { under: withoutOuterScope(walk.under) } : {}),
          }
        : walk;
    try {
      return walkActionRules(actionWalk, permix, resource, record, actionOrRule, visited);
    } finally {
      visited.delete(key);
    }
  };
  // why: a node at no hops is on the starting row, where the walk is shallow; only a hop makes it repeat
  if (hops === 0) return algebra.any([granted, walkRules]);
  oneCheck.answers ??= new WeakMap();
  let byNode = oneCheck.answers.get(record);
  if (!byNode) {
    byNode = new Map();
    oneCheck.answers.set(record, byNode);
  }
  const node = modeOfWalk(walk) + key;
  const remembered = byNode.get(node);
  if (
    remembered &&
    !(
      remembered.footprint &&
      isFootprintOnPath(remembered.footprint, visited, ++oneCheck.footprintChecks)
    )
  ) {
    addToFootprint(oneCheck, remembered);
    return remembered.answer;
  }
  const footprintOfCaller = oneCheck.footprintOfThisNode;
  oneCheck.footprintOfThisNode = undefined;
  const foundBefore = oneCheck.nodesFoundOnPath;
  let answer: T;
  let footprint: RememberedAnswer<T>[] | undefined;
  try {
    answer = algebra.any([granted, walkRules]);
  } finally {
    footprint = oneCheck.footprintOfThisNode;
    oneCheck.footprintOfThisNode = footprintOfCaller;
  }
  if (oneCheck.nodesFoundOnPath === foundBefore) {
    const kept: RememberedAnswer<T> = { key, answer, footprint, checkedAt: 0 };
    byNode.set(node, kept);
    addToFootprint(oneCheck, kept);
  }
  return answer;
};

const walkActionRules = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  actionOrRule: string,
  visited: Visited,
): T => {
  const actions = walk.schemaMap.permissions[resource]?.actions;
  const schemaRule = actions ? (own(actions, actionOrRule) ?? null) : null;
  const rawRowRules = record.permissionRules;
  const rowRules = isPlainObject(rawRowRules)
    ? (rawRowRules as Record<string, ActionRule>)
    : undefined;
  const additionalRuleMaps = additionalRuleMapsFor(resource, walk.additionalRuleSources);
  const node = `${resource}\u0000${actionOrRule}`;
  const rowRule = rowRules ? own(rowRules, actionOrRule) : undefined;
  const rowRuleHolds =
    rowRule !== undefined &&
    answerOnce(walk.oneCheck.rowRulesThatHold, record, node, () => {
      assertStoredActionRule(
        walk.schemaMap,
        resource,
        actionOrRule,
        rowRule,
        rowRules,
        additionalRuleMaps,
      );
      return true;
    });
  const additionalRulesThatHold = additionalRuleMaps.length
    ? answerOnce(walk.oneCheck.additionalRulesThatHold, record, node, () =>
        validatedAdditionalRulesFor(
          walk.schemaMap,
          resource,
          actionOrRule,
          additionalRuleMaps,
          rowRules,
        ),
      )
    : [];
  // A record's own rule and the app's additional rules are additive (OR) with the schema rule: each can only widen.
  const added = [...(rowRuleHolds ? [rowRule as ActionRule] : []), ...additionalRulesThatHold];
  const merged: ActionRule = added.length ? { any: [schemaRule, ...added] } : schemaRule;
  return walk.algebra.any([
    () => evaluate(walk, permix, resource, record, merged, visited),
    () =>
      walk.leaves?.entitled
        ? walk.leaves.entitled(walk, resource, record, actionOrRule)
        : entitled(walk, permix, resource, record, actionOrRule, visited),
  ]);
};

// An item of a supplied list has no actions: only its rules, in any and all, hold on it.
export const holdsOnSuppliedRow = (rule: ActionRule, row: Row): boolean => {
  if (typeof rule === 'boolean') return rule;
  if (rule === null || typeof rule !== 'object') return false;
  if ('rule' in rule) return checkRule(rule.rule, row) === true;
  if ('any' in rule) return rule.any.some((child) => holdsOnSuppliedRow(child, row));
  if ('all' in rule) return rule.all.every((child) => holdsOnSuppliedRow(child, row));
  return false;
};

/** Whether any item in a supplied list (`actor:User.devices`) satisfies `rule.condition`. */
export const holdsOnSuppliedList = (rule: ListCheck, filled: Row): boolean => {
  const items = readOwnPath(filled, rule.rel);
  return (
    Array.isArray(items) &&
    items.some((item) => isPlainObject(item) && holdsOnSuppliedRow(rule.condition, item as Row))
  );
};

const walkRule = <R extends string, T>(
  walk: Walk<R, T>,
  permix: PermixLike,
  resource: R,
  record: Row,
  rule: Exclude<ActionRule, string | boolean | null>,
  visited: Visited,
): T => {
  const { algebra } = walk;
  if ('arrayOperator' in rule) {
    // why: under an item only the declared down tree exists; a second list is never crossed
    if (walk.under) return algebra.none;
    if (suppliedModelAt(walk.schemaMap, pathSegments(rule.rel)[0] ?? '')) {
      if (walk.leaves?.suppliedList) return walk.leaves.suppliedList(walk, resource, record, rule);
      const filled = recordWithSuppliedData(
        walk.schemaMap,
        resource,
        record,
        walk.bridgeData,
        walk.suppliedDictionary(),
      );
      return holdsOnSuppliedList(rule, filled) ? algebra.unit : algebra.none;
    }
    const walked = walkListPath(walk.schemaMap, resource, rule.rel);
    if ('code' in walked) return algebra.none;
    let hostRecord: Row = record;
    for (const segment of walked.toOnePrefix) {
      const related = hostRecord[segment] as Row | null | undefined;
      if (!related || Array.isArray(related)) return algebra.none;
      hostRecord = related;
    }
    const items = hostRecord[walked.listField];
    if (!Array.isArray(items)) return algebra.none;
    const under: Walk<R, T> = {
      ...walk,
      under: walked.under,
      outerRecord: record,
      hops: (walk.hops ?? 0) + 1,
      ...(walk.above ? { above: noRows } : {}),
    };
    return algebra.any(
      items
        .filter((item): item is Row => isPlainObject(item))
        .map(
          (item) => () =>
            evaluate(
              under,
              permix,
              walked.listRelation.resource as R,
              item,
              rule.condition,
              visited,
            ),
        ),
    );
  }
  if ('rel' in rule && 'action' in rule) {
    if (
      walk.under &&
      whyRelationPathCannotBeWalked(
        walk.schemaMap,
        lensesAtRow(walk.schemaMap, resource, walk.under),
        rule.rel,
      ) !== null
    )
      return algebra.none;
    const segments = rule.rel.split('.');
    let currentResource = resource;
    let current: Row = record;
    const walked: string[] = [];
    for (const segment of segments) {
      const hop = bridgeHop(bridgesWalkedFromRecords(walk.schemaMap), currentResource, segment);
      if (hop) {
        if (walk.under) return algebra.none;
        const farId = current[hop.localOn];
        if (isNil(farId)) return algebra.none;
        const far = lookupFar(walk.bridgeDictionary(), hop, String(farId));
        if (!far) return algebra.none;
        current = far;
        currentResource = hop.farResource as R;
      } else {
        const related = current[segment] as Row | null | undefined;
        if (!related || Array.isArray(related)) return algebra.none;
        const next = relationOf(walk.schemaMap, currentResource, segment);
        if (!next) return algebra.none;
        walked.push(segment);
        current = related;
        currentResource = next.resource;
      }
    }
    const under = walk.under && {
      ...withoutOuterScope(walk.under),
      prefix: [...walk.under.prefix, ...walked],
    };
    const hopped = {
      ...walk,
      outerRecord: undefined,
      hops: (walk.hops ?? 0) + 1,
      ...(under ? { under } : {}),
    };
    return evaluate(hopped, permix, currentResource, current, rule.action, visited);
  }

  if ('rule' in rule) {
    if (walk.leaves?.rule) return walk.leaves.rule(walk, resource, record, rule.rule);
    const filled = recordWithSuppliedData(
      walk.schemaMap,
      resource,
      record,
      walk.bridgeData,
      walk.suppliedDictionary(),
    );
    return checkListItemRule(rule.rule, filled, walk.under?.outer ? walk.outerRecord : undefined)
      ? algebra.unit
      : algebra.none;
  }
  if ('any' in rule) {
    return algebra.any(
      rule.any.map((r) => () => evaluate(walk, permix, resource, record, r, visited)),
    );
  }
  if ('all' in rule) {
    return algebra.all(
      rule.all.map((r) => () => evaluate(walk, permix, resource, record, r, visited)),
    );
  }

  return algebra.none;
};
