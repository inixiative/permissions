import { hasColumn, own, separatedKey } from '@inixiative/field-map';
import {
  ArrayOperator,
  andCondition,
  type BridgeDictionary,
  type Condition,
  Operator,
  orCondition,
  pathSegments,
  prefixConditionFields,
  type RuleValue,
} from '@inixiative/json-rules';
import {
  additionalRuleMapsFor,
  assertOrReportStoredActionRule,
  validatedAdditionalRulesFor,
} from '../additionalRules';
import { anchorPathRelations } from '../anchorPath';
import { bridgeHop } from '../bridgeHop';
import { entitlementsForAction } from '../entitled';
import { holdsOnSuppliedList } from '../evaluate';
import { answerOnce } from '../freezeThenJudgeOnce';
import { asOwner, permixId } from '../identity';
import {
  lensesAtRow,
  type PositionUnderListItem,
  walkListPath,
  whyEntitlementWhereLeavesLens,
  whyRelationPathCannotBeWalked,
} from '../lens';
import { losslessValueKey } from '../losslessValueKey';
import { grantsOf } from '../permix';
import { reflectCondition } from '../reflectCondition';
import { type InvalidStoredRule, ReflectionRefusal } from '../reflectionErrors';
import { relationOf } from '../relations';
import { fieldOfResource, modelOfResource } from '../resourceNames';
import type { ResolvedSchemaMap } from '../schemaMap';
import { scopeToCurrentElement } from '../scopeToCurrentElement';
import { bridgesWalkedFromRecords, recordWithSuppliedData, suppliedModelAt } from '../supplied';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike, Row } from '../types';

const stringIdCondition = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  fieldName: string,
  ids: readonly string[],
): Condition => {
  const field = fieldOfResource(schemaMap, resource, fieldName);
  if (
    !field ||
    !hasColumn(field) ||
    field.isList ||
    (field.kind !== 'enum' && field.type !== 'String')
  )
    return false;
  const unique = [...new Set(ids.filter((id) => id !== ''))];
  if (unique.length === 0) return false;
  return {
    field: fieldName,
    operator: unique.length === 1 ? Operator.equals : Operator.in,
    value: unique.length === 1 ? unique[0] : unique,
    caseInsensitive: false,
  } as Condition;
};

type Position = {
  hopPath: string;
  under?: PositionUnderListItem;
};

type ReflectedOutcome = {
  condition: Condition;
  /** True when an `activeAtHop` entitlement guard short-circuited anywhere in this subtree, so
   *  the result depends on the active call stack and must not be cached across positions. */
  hitHopGuard: boolean;
};

type ReflectionContext<R extends string> = {
  schemaMap: ResolvedSchemaMap<R>;
  idField: string;
  bridgeData?: Record<string, Row[]>;
  suppliedDictionary: () => BridgeDictionary | undefined;
  additionalRuleSources: readonly (AdditionalRules<R> | undefined)[];
  rowRuleShapes?: Partial<Record<R, readonly Record<string, ActionRule>[]>>;
  onInvalidStoredRule?: (info: InvalidStoredRule) => void;
  reportedInvalidRules: Set<string>;
  suppliedRows: Map<string, Row>;
  pinnedRowShapes: Map<string, Record<string, ActionRule>>;
  reflectedActions: Map<string, Condition>;
  prefixedConditions: WeakMap<object, Map<string, Condition>>;
  whereKeys: WeakMap<object, string | null>;
  activeRecursion: Set<string>;
  activeAtHop: Set<string>;
};

const prefixedConditionFor = <R extends string>(
  context: ReflectionContext<R>,
  condition: Condition,
  prefix: string,
): Condition => {
  if (typeof condition !== 'object' || condition === null) return condition;
  return answerOnce(context.prefixedConditions, condition, prefix, () =>
    prefixConditionFields(condition, prefix, { paths: true }),
  );
};

const suppliedRowFor = <R extends string>(context: ReflectionContext<R>, resource: string): Row => {
  let row = context.suppliedRows.get(resource);
  if (!row) {
    row = recordWithSuppliedData(
      context.schemaMap,
      resource,
      {},
      context.bridgeData,
      context.suppliedDictionary(),
    );
    context.suppliedRows.set(resource, row);
  }
  return row;
};

const locationOf = (at: Position, resource: string, detail?: string): string =>
  `${at.hopPath ? `${at.hopPath}:` : ''}${resource}${detail ? `.${detail}` : ''}`;

const reportInvalidStoredRule = <R extends string>(
  context: ReflectionContext<R>,
  info: InvalidStoredRule,
): void => {
  if (!context.onInvalidStoredRule) return;
  const key = separatedKey(
    info.source,
    info.resource,
    info.action,
    JSON.stringify(info.error.message),
  );
  if (context.reportedInvalidRules.has(key)) return;
  context.reportedInvalidRules.add(key);
  context.onInvalidStoredRule(info);
};

const reflectRowRuleShape = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  action: string,
  shape: Record<string, ActionRule>,
  additionalRuleMaps: readonly Record<string, ActionRule>[],
  at: Position,
  emitGuard: boolean,
): ReflectedOutcome => {
  const rule = own(shape, action);
  if (rule === undefined) return { condition: false, hitHopGuard: false };
  const valid = assertOrReportStoredActionRule(
    context.schemaMap,
    resource,
    action,
    rule,
    shape,
    additionalRuleMaps,
    context.onInvalidStoredRule
      ? (error) =>
          reportInvalidStoredRule(context, { resource, action, source: 'rowRule', rule, error })
      : undefined,
  );
  if (!valid) return { condition: false, hitHopGuard: false };
  const residual = reflectRuleOutcome(context, permix, resource, rule, at);
  if (residual.condition === false) return residual;
  if (!emitGuard) return residual;
  const guard: Condition = {
    field: 'permissionRules',
    operator: Operator.equals,
    value: shape as unknown as RuleValue,
    caseInsensitive: false,
  };
  return {
    condition: andCondition([guard, residual.condition]),
    hitHopGuard: residual.hitHopGuard,
  };
};

const reflectRowRulesForAction = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  action: string,
  shapes: readonly Record<string, ActionRule>[],
  additionalRuleMaps: readonly Record<string, ActionRule>[],
  at: Position,
): ReflectedOutcome[] => {
  const pinned = context.pinnedRowShapes.get(at.hopPath);
  if (pinned !== undefined)
    return [
      reflectRowRuleShape(context, permix, resource, action, pinned, additionalRuleMaps, at, false),
    ];
  // Pin each shape at `at.hopPath` while reflecting its body so nested action delegations on the
  // same row cannot mix two different rows' shapes (avoiding spurious cross-row cycles).
  const outcomes: ReflectedOutcome[] = [];
  for (const shape of shapes) {
    context.pinnedRowShapes.set(at.hopPath, shape);
    try {
      outcomes.push(
        reflectRowRuleShape(context, permix, resource, action, shape, additionalRuleMaps, at, true),
      );
    } finally {
      context.pinnedRowShapes.delete(at.hopPath);
    }
  }
  return outcomes;
};

const reflectEntitlementGroup = <R extends string>(
  context: ReflectionContext<R>,
  representative: Entitlement,
  anchorIds: readonly string[],
  resource: R,
  action: string,
  at: Position,
): ReflectedOutcome => {
  const ownerHopKey = separatedKey(
    String(permixId(representative.owner)),
    at.hopPath,
    resource,
    action,
  );
  if (context.activeAtHop.has(ownerHopKey)) return { condition: false, hitHopGuard: true };

  const { anchor, where } = representative;
  if (
    where !== undefined &&
    whyEntitlementWhereLeavesLens(context.schemaMap, resource, where) !== null
  )
    return { condition: false, hitHopGuard: false };
  const itemLenses = at.under ? lensesAtRow(context.schemaMap, resource, at.under) : undefined;
  if (
    itemLenses &&
    anchor.path &&
    whyRelationPathCannotBeWalked(context.schemaMap, itemLenses, anchor.path) !== null
  )
    return { condition: false, hitHopGuard: false };

  const hops = anchorPathRelations(context.schemaMap, resource, anchor);
  if (!hops) return { condition: false, hitHopGuard: false };

  // Anchor paths enforce relation.kinds at every hop, matching anchorRowReachedFrom(..., true).
  const kindConditions: Condition[] = [];
  const walked: string[] = [];
  for (const { segment, relation } of hops) {
    if (relation.kinds) {
      const kindField = walked.length
        ? `${walked.join('.')}.${relation.kinds.field}`
        : relation.kinds.field;
      kindConditions.push({
        field: kindField,
        operator: Operator.in,
        value: [...relation.kinds.values],
        caseInsensitive: false,
      });
    }
    walked.push(segment);
  }

  const path = locationOf(at, resource, `${action}.entitlement`);
  const idCondition = stringIdCondition(
    context.schemaMap,
    anchor.resource,
    context.idField,
    anchorIds,
  );
  if (idCondition === false) return { condition: false, hitHopGuard: false };
  const anchorCondition = anchor.path
    ? prefixConditionFields(idCondition, anchor.path, { paths: true })
    : idCondition;

  const whereCondition =
    where === undefined
      ? true
      : reflectCondition(where, {
          schemaMap: context.schemaMap,
          knownRow: () => suppliedRowFor(context, resource),
          path: `${path}.where`,
          resource,
          ...(itemLenses ? { itemLenses } : {}),
        });
  if (whereCondition === false) return { condition: false, hitHopGuard: false };

  const ownerOutcome = reflectRuleOutcome(
    context,
    asOwner(representative.owner),
    resource,
    action,
    at,
  );
  if (ownerOutcome.condition === false) return ownerOutcome;

  return {
    condition: andCondition([
      ...kindConditions,
      anchorCondition,
      whereCondition,
      ownerOutcome.condition,
    ]),
    hitHopGuard: ownerOutcome.hitHopGuard,
  };
};

const reflectEntitlements = <R extends string>(
  context: ReflectionContext<R>,
  entitlements: readonly Entitlement[],
  resource: R,
  action: string,
  at: Position,
): ReflectedOutcome[] => {
  if (entitlements.length === 0) return [];
  if (entitlements.length === 1) {
    const only = entitlements[0];
    return [reflectEntitlementGroup(context, only, [only.anchor.id], resource, action, at)];
  }
  const groups: { representative: Entitlement; anchorIds: string[] }[] = [];
  const byKey = new Map<string, { representative: Entitlement; anchorIds: string[] }>();
  for (const entitlement of entitlements) {
    const whereKey =
      entitlement.where === undefined ? '' : losslessValueKey(entitlement.where, context.whereKeys);
    if (whereKey === null) {
      groups.push({ representative: entitlement, anchorIds: [entitlement.anchor.id] });
      continue;
    }
    const key = separatedKey(
      entitlement.anchor.resource,
      entitlement.anchor.path ?? '',
      String(permixId(entitlement.owner)),
      whereKey,
    );
    let group = byKey.get(key);
    if (!group) {
      group = { representative: entitlement, anchorIds: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.anchorIds.push(entitlement.anchor.id);
  }
  return groups.map(({ representative, anchorIds }) =>
    reflectEntitlementGroup(context, representative, anchorIds, resource, action, at),
  );
};

const reflectNamedAction = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  action: string,
  at: Position,
): ReflectedOutcome => {
  const path = locationOf(at, resource, action);
  const grants = grantsOf(permix, resource, action);
  if (grants === 'opaque')
    throw new ReflectionRefusal(
      'opaque_permix',
      path,
      'admittedRecords requires a Permix created by createPermissions',
    );
  if (grants === 'callback')
    throw new ReflectionRefusal(
      'callback_grant',
      path,
      `callback grant on \`${resource}.${action}\` cannot be reflected statically`,
    );
  if (grants === 'all') return { condition: true, hitHopGuard: false };

  if (!modelOfResource(context.schemaMap, resource))
    throw new ReflectionRefusal(
      'unsupported_condition',
      path,
      `\`${resource}\` has no field map and cannot be reflected statically`,
    );

  const hasRowPermissionRules = Boolean(
    fieldOfResource(context.schemaMap, resource, 'permissionRules'),
  );
  const rowShapes =
    hasRowPermissionRules && context.rowRuleShapes && Object.hasOwn(context.rowRuleShapes, resource)
      ? context.rowRuleShapes[resource]
      : undefined;
  if (hasRowPermissionRules && rowShapes === undefined)
    throw new ReflectionRefusal(
      'row_permission_rules',
      path,
      `\`${resource}\` carries per-row \`permissionRules\`; pass \`rowRuleShapes['${resource}']\` to reflect it`,
    );

  const tableKey = permixId(permix);
  const recursionKey = separatedKey(String(tableKey), at.under?.list, resource, action);
  const hopKey = separatedKey(String(tableKey), at.hopPath, resource, action);
  if (context.activeRecursion.has(recursionKey))
    throw new ReflectionRefusal(
      'cycle',
      path,
      `recursive action \`${resource}.${action}\` cannot be reflected statically`,
    );

  const pinnedShape = context.pinnedRowShapes.get(at.hopPath);
  // Only cache outside list-item lenses (`!at.under`): inside a list item, `whyRelationPathCannotBeWalked`
  // truncates deeper branches by prefix depth, so a non-throwing deeper evaluation could mask a cycle
  // that a shallower caller would reach. Outside list items, every completed non-guarded subtree is
  // provably acyclic and independent of ancestor call stack.
  const cacheKey = at.under
    ? null
    : separatedKey(
        String(tableKey),
        resource,
        action,
        pinnedShape ? String(rowShapes?.indexOf(pinnedShape) ?? '') : '',
      );
  if (cacheKey !== null) {
    const cached = context.reflectedActions.get(cacheKey);
    if (cached !== undefined) return { condition: cached, hitHopGuard: false };
  }

  context.activeRecursion.add(recursionKey);
  context.activeAtHop.add(hopKey);
  try {
    const directCondition = grants.length
      ? stringIdCondition(context.schemaMap, resource, context.idField, grants)
      : false;
    const actions = context.schemaMap.permissions[resource]?.actions;
    const schemaRule = actions ? (own(actions, action) ?? null) : null;
    const additionalRuleMaps = additionalRuleMapsFor(resource, context.additionalRuleSources);
    const reportAdditionalInvalid = context.onInvalidStoredRule
      ? (rule: ActionRule, error: Error) =>
          reportInvalidStoredRule(context, {
            resource,
            action,
            source: 'additionalRule',
            rule,
            error,
          })
      : undefined;
    const rawAdditionalRules = validatedAdditionalRulesFor(
      context.schemaMap,
      resource,
      action,
      additionalRuleMaps,
      pinnedShape,
      reportAdditionalInvalid,
    );
    // When unpinned on a resource with rowRuleShapes, also verify each additionalRule does not
    // cycle with any row shape (matching evaluate.ts, which validates additionalRules alongside
    // record.permissionRules before delegating).
    const additionalRules =
      pinnedShape === undefined && rowShapes?.length
        ? rawAdditionalRules.filter((rule) =>
            rowShapes.every((shape) =>
              assertOrReportStoredActionRule(
                context.schemaMap,
                resource,
                action,
                rule,
                shape,
                additionalRuleMaps,
                reportAdditionalInvalid
                  ? (error) => reportAdditionalInvalid(rule, error)
                  : undefined,
              ),
            ),
          )
        : rawAdditionalRules;
    const rowRuleOutcomes = rowShapes?.length
      ? reflectRowRulesForAction(
          context,
          permix,
          resource,
          action,
          rowShapes,
          additionalRuleMaps,
          at,
        )
      : [];
    const entitlements = entitlementsForAction(context.schemaMap, permix, resource, action);

    const outcomes: ReflectedOutcome[] = [
      reflectRuleOutcome(context, permix, resource, schemaRule, at),
      ...additionalRules.map((rule) => reflectRuleOutcome(context, permix, resource, rule, at)),
      ...rowRuleOutcomes,
      ...reflectEntitlements(context, entitlements, resource, action, at),
    ];
    let hitHopGuard = false;
    const conditions: Condition[] = [directCondition];
    for (const outcome of outcomes) {
      if (outcome.hitHopGuard) hitHopGuard = true;
      conditions.push(outcome.condition);
    }

    const condition = orCondition(conditions);
    if (cacheKey !== null && !hitHopGuard) context.reflectedActions.set(cacheKey, condition);
    return { condition, hitHopGuard };
  } finally {
    context.activeRecursion.delete(recursionKey);
    context.activeAtHop.delete(hopKey);
  }
};

const reflectRuleOutcome = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  rule: ActionRule,
  at: Position,
): ReflectedOutcome => {
  if (permix.isSuperadmin?.()) return { condition: true, hitHopGuard: false };
  if (rule === null || rule === false) return { condition: false, hitHopGuard: false };
  if (rule === true) return { condition: true, hitHopGuard: false };
  if (typeof rule === 'string') return reflectNamedAction(context, permix, resource, rule, at);

  if ('arrayOperator' in rule) {
    if (at.under) return { condition: false, hitHopGuard: false };
    if (suppliedModelAt(context.schemaMap, pathSegments(rule.rel)[0] ?? ''))
      return {
        condition: holdsOnSuppliedList(rule, suppliedRowFor(context, resource)),
        hitHopGuard: false,
      };
    const walked = walkListPath(context.schemaMap, resource, rule.rel);
    if ('code' in walked) return { condition: false, hitHopGuard: false };
    const itemOutcome = reflectRuleOutcome(
      context,
      permix,
      walked.listRelation.resource as R,
      rule.condition,
      {
        hopPath: at.hopPath ? `${at.hopPath}.${rule.rel}[]` : `${rule.rel}[]`,
        under: walked.under,
      },
    );
    if (itemOutcome.condition === false) return itemOutcome;
    return {
      condition: {
        field: rule.rel,
        arrayOperator: ArrayOperator.any,
        condition: scopeToCurrentElement(itemOutcome.condition),
      },
      hitHopGuard: itemOutcome.hitHopGuard,
    };
  }

  if ('rel' in rule && 'action' in rule) {
    if (
      at.under &&
      whyRelationPathCannotBeWalked(
        context.schemaMap,
        lensesAtRow(context.schemaMap, resource, at.under),
        rule.rel,
      ) !== null
    )
      return { condition: false, hitHopGuard: false };
    const segments = rule.rel.split('.');
    let currentResource: R = resource;
    let currentUnder = at.under;
    for (const segment of segments) {
      const hop = bridgeHop(bridgesWalkedFromRecords(context.schemaMap), currentResource, segment);
      if (hop) {
        if (currentUnder) return { condition: false, hitHopGuard: false };
        throw new ReflectionRefusal(
          'cross_source_bridge',
          locationOf(at, resource, rule.rel),
          `cross-source bridge \`${currentResource}.${segment}\` cannot be reflected statically`,
        );
      }
      const next = relationOf(context.schemaMap, currentResource, segment);
      if (!next) return { condition: false, hitHopGuard: false };
      if (currentUnder)
        currentUnder = { ...currentUnder, prefix: [...currentUnder.prefix, segment] };
      currentResource = next.resource;
    }
    const targetOutcome = reflectRuleOutcome(context, permix, currentResource, rule.action, {
      hopPath: at.hopPath ? `${at.hopPath}.${rule.rel}` : rule.rel,
      under: currentUnder,
    });
    if (targetOutcome.condition === false) return targetOutcome;
    const exists: Condition = { field: rule.rel, operator: Operator.exists };
    if (targetOutcome.condition === true)
      return { condition: exists, hitHopGuard: targetOutcome.hitHopGuard };
    return {
      condition: andCondition([
        exists,
        prefixedConditionFor(context, targetOutcome.condition, rule.rel),
      ]),
      hitHopGuard: targetOutcome.hitHopGuard,
    };
  }

  if ('rule' in rule) {
    const itemLenses = at.under ? lensesAtRow(context.schemaMap, resource, at.under) : undefined;
    return {
      condition: reflectCondition(rule.rule, {
        schemaMap: context.schemaMap,
        knownRow: () => suppliedRowFor(context, resource),
        path: locationOf(at, resource),
        resource,
        ...(itemLenses ? { itemLenses } : {}),
      }),
      hitHopGuard: false,
    };
  }

  if ('any' in rule) {
    let hitHopGuard = false;
    const conditions = rule.any.map((child) => {
      const outcome = reflectRuleOutcome(context, permix, resource, child, at);
      if (outcome.hitHopGuard) hitHopGuard = true;
      return outcome.condition;
    });
    return { condition: orCondition(conditions), hitHopGuard };
  }

  if ('all' in rule) {
    let hitHopGuard = false;
    const conditions = rule.all.map((child) => {
      const outcome = reflectRuleOutcome(context, permix, resource, child, at);
      if (outcome.hitHopGuard) hitHopGuard = true;
      return outcome.condition;
    });
    return { condition: andCondition(conditions), hitHopGuard };
  }

  return { condition: false, hitHopGuard: false };
};

export const reflectRule = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  rule: ActionRule,
  at: Position,
): Condition => reflectRuleOutcome(context, permix, resource, rule, at).condition;
