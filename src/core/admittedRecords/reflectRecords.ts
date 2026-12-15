import { hasColumn, own } from '@inixiative/field-map';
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
  storedActionRuleError,
  validatedAdditionalRulesFor,
} from '../additionalRules';
import { anchorPathRelations } from '../anchorPath';
import { bridgeHop } from '../bridgeHop';
import { entitlementsForAction } from '../entitled';
import { holdsOnSuppliedList } from '../evaluate';
import { asOwner, permixId } from '../identity';
import {
  lensesAtRow,
  type PositionUnderListItem,
  walkListPath,
  whyEntitlementWhereLeavesLens,
  whyRelationPathCannotBeWalked,
  withoutOuterScope,
} from '../lens';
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
  activeRecursion: Set<string>;
  activeAtHop: Set<string>;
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
  const key = `${info.source}\u0000${info.resource}\u0000${info.action}\u0000${info.error.message}`;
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
): Condition => {
  const rule = own(shape, action);
  if (rule === undefined) return false;
  const error = storedActionRuleError(
    context.schemaMap,
    resource,
    action,
    rule,
    shape,
    additionalRuleMaps,
  );
  if (error) {
    if (context.onInvalidStoredRule) {
      reportInvalidStoredRule(context, { resource, action, source: 'rowRule', rule, error });
      return false;
    }
    throw error;
  }
  const residual = reflectRule(context, permix, resource, rule, at);
  if (residual === false) return false;
  if (!emitGuard) return residual;
  const guard: Condition = {
    field: 'permissionRules',
    operator: Operator.equals,
    value: shape as unknown as RuleValue,
    caseInsensitive: false,
  };
  return andCondition([guard, residual]);
};

const reflectRowRulesForAction = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  action: string,
  shapes: readonly Record<string, ActionRule>[],
  additionalRuleMaps: readonly Record<string, ActionRule>[],
  at: Position,
): Condition[] => {
  const pinned = context.pinnedRowShapes.get(at.hopPath);
  if (pinned !== undefined)
    return [
      reflectRowRuleShape(context, permix, resource, action, pinned, additionalRuleMaps, at, false),
    ];
  // Pin each shape at `at.hopPath` while reflecting its body so nested action delegations on the
  // same row cannot mix two different rows' shapes (avoiding spurious cross-row cycles).
  const arms: Condition[] = [];
  for (const shape of shapes) {
    context.pinnedRowShapes.set(at.hopPath, shape);
    try {
      arms.push(
        reflectRowRuleShape(context, permix, resource, action, shape, additionalRuleMaps, at, true),
      );
    } finally {
      context.pinnedRowShapes.delete(at.hopPath);
    }
  }
  return arms;
};

const reflectEntitlement = <R extends string>(
  context: ReflectionContext<R>,
  entitlement: Entitlement,
  resource: R,
  action: string,
  at: Position,
): Condition => {
  const ownerHopKey = `${permixId(entitlement.owner)}\u0000${at.hopPath}\u0000${resource}\u0000${action}`;
  if (context.activeAtHop.has(ownerHopKey)) return false;

  const { anchor, where } = entitlement;
  if (
    where !== undefined &&
    whyEntitlementWhereLeavesLens(context.schemaMap, resource, where) !== null
  )
    return false;
  const itemLenses = at.under ? lensesAtRow(context.schemaMap, resource, at.under) : undefined;
  if (
    itemLenses &&
    anchor.path &&
    whyRelationPathCannotBeWalked(context.schemaMap, itemLenses, anchor.path) !== null
  )
    return false;

  const hops = anchorPathRelations(context.schemaMap, resource, anchor);
  if (!hops) return false;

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
  const idCondition = stringIdCondition(context.schemaMap, anchor.resource, context.idField, [
    anchor.id,
  ]);
  if (idCondition === false) return false;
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
  if (whereCondition === false) return false;

  const ownerCondition = reflectRule(context, asOwner(entitlement.owner), resource, action, at);
  if (ownerCondition === false) return false;

  return andCondition([...kindConditions, anchorCondition, whereCondition, ownerCondition]);
};

const reflectNamedAction = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  action: string,
  at: Position,
): Condition => {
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
  if (grants === 'all') return true;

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
  const recursionKey = `${tableKey}\u0000${at.under?.list ?? ''}\u0000${resource}\u0000${action}`;
  const hopKey = `${tableKey}\u0000${at.hopPath}\u0000${resource}\u0000${action}`;
  if (context.activeRecursion.has(recursionKey))
    throw new ReflectionRefusal(
      'cycle',
      path,
      `recursive action \`${resource}.${action}\` cannot be reflected statically`,
    );

  context.activeRecursion.add(recursionKey);
  context.activeAtHop.add(hopKey);
  try {
    const directCondition = grants.length
      ? stringIdCondition(context.schemaMap, resource, context.idField, grants)
      : false;
    const actions = context.schemaMap.permissions[resource]?.actions;
    const schemaRule = actions ? (own(actions, action) ?? null) : null;
    const additionalRuleMaps = additionalRuleMapsFor(resource, context.additionalRuleSources);
    const pinnedShape = context.pinnedRowShapes.get(at.hopPath);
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
        ? rawAdditionalRules.filter((rule) => {
            for (const shape of rowShapes) {
              const error = storedActionRuleError(
                context.schemaMap,
                resource,
                action,
                rule,
                shape,
                additionalRuleMaps,
              );
              if (!error) continue;
              if (reportAdditionalInvalid) {
                reportAdditionalInvalid(rule, error);
                return false;
              }
              throw error;
            }
            return true;
          })
        : rawAdditionalRules;
    const actionAt: Position = at.under?.outer ? { ...at, under: withoutOuterScope(at.under) } : at;
    const rowRuleArms = rowShapes?.length
      ? reflectRowRulesForAction(
          context,
          permix,
          resource,
          action,
          rowShapes,
          additionalRuleMaps,
          actionAt,
        )
      : [];
    const entitlements = entitlementsForAction(context.schemaMap, permix, resource, action);

    return orCondition([
      directCondition,
      reflectRule(context, permix, resource, schemaRule, actionAt),
      ...additionalRules.map((rule) => reflectRule(context, permix, resource, rule, actionAt)),
      ...rowRuleArms,
      ...entitlements.map((entitlement) =>
        reflectEntitlement(context, entitlement, resource, action, actionAt),
      ),
    ]);
  } finally {
    context.activeRecursion.delete(recursionKey);
    context.activeAtHop.delete(hopKey);
  }
};

export const reflectRule = <R extends string>(
  context: ReflectionContext<R>,
  permix: PermixLike,
  resource: R,
  rule: ActionRule,
  at: Position,
): Condition => {
  if (permix.isSuperadmin?.()) return true;
  if (rule === null || rule === false) return false;
  if (rule === true) return true;
  if (typeof rule === 'string') return reflectNamedAction(context, permix, resource, rule, at);

  if ('arrayOperator' in rule) {
    if (at.under) return false;
    if (suppliedModelAt(context.schemaMap, pathSegments(rule.rel)[0] ?? ''))
      return holdsOnSuppliedList(rule, suppliedRowFor(context, resource));
    const walked = walkListPath(context.schemaMap, resource, rule.rel);
    if ('code' in walked) return false;
    const itemCondition = reflectRule(
      context,
      permix,
      walked.listRelation.resource as R,
      rule.condition,
      {
        hopPath: at.hopPath ? `${at.hopPath}.${rule.rel}[]` : `${rule.rel}[]`,
        under: walked.under,
      },
    );
    if (itemCondition === false) return false;
    return {
      field: rule.rel,
      arrayOperator: ArrayOperator.any,
      condition: scopeToCurrentElement(itemCondition),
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
      return false;
    const segments = rule.rel.split('.');
    let currentResource: R = resource;
    let currentUnder = at.under ? withoutOuterScope(at.under) : undefined;
    for (const segment of segments) {
      const hop = bridgeHop(bridgesWalkedFromRecords(context.schemaMap), currentResource, segment);
      if (hop) {
        if (currentUnder) return false;
        throw new ReflectionRefusal(
          'cross_source_bridge',
          locationOf(at, resource, rule.rel),
          `cross-source bridge \`${currentResource}.${segment}\` cannot be reflected statically`,
        );
      }
      const next = relationOf(context.schemaMap, currentResource, segment);
      if (!next) return false;
      if (currentUnder)
        currentUnder = { ...currentUnder, prefix: [...currentUnder.prefix, segment] };
      currentResource = next.resource;
    }
    const targetCondition = reflectRule(context, permix, currentResource, rule.action, {
      hopPath: at.hopPath ? `${at.hopPath}.${rule.rel}` : rule.rel,
      under: currentUnder,
    });
    if (targetCondition === false) return false;
    const exists: Condition = { field: rule.rel, operator: Operator.exists };
    if (targetCondition === true) return exists;
    return andCondition([
      exists,
      prefixConditionFields(targetCondition, rule.rel, { paths: true }),
    ]);
  }

  if ('rule' in rule) {
    const itemLenses = at.under ? lensesAtRow(context.schemaMap, resource, at.under) : undefined;
    return reflectCondition(rule.rule, {
      schemaMap: context.schemaMap,
      knownRow: () => suppliedRowFor(context, resource),
      path: locationOf(at, resource),
      resource,
      ...(itemLenses ? { itemLenses } : {}),
    });
  }

  if ('any' in rule)
    return orCondition(rule.any.map((child) => reflectRule(context, permix, resource, child, at)));

  if ('all' in rule)
    return andCondition(rule.all.map((child) => reflectRule(context, permix, resource, child, at)));

  return false;
};
