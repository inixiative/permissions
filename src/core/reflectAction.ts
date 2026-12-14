import {
  ArrayOperator,
  type Condition,
  Operator,
  prefixConditionFields,
} from '@inixiative/json-rules';
import { uniqBy } from 'lodash-es';
import { entitlementsForAction } from './entitled';
import { permixId } from './identity';
import { interpretAction } from './interpretAction';
import { interpretRule } from './interpretRule';
import {
  type LensesAtRow,
  lensesAtListItem,
  lensesAtRow,
  whyEntitlementWhereLeavesLens,
  whyWhereLeavesLensAtRow,
} from './lens';
import { dottedPath, skipsHydration } from './permissionsAnnotation';
import { type ActionState, installedPermissions } from './permix';
import { idField } from './recordId';
import { pseudoFieldsOf, relationOf } from './relations';
import { fieldOfResource } from './resourceNames';
import { walkRelationPath } from './ruleReads';
import type { ResolvedSchemaMap } from './schemaMap';
import type { ActionRule, AdditionalRules, Entitlement, PermixLike } from './types';

/** Exact for the current snapshot of fully hydrated rows of the declared schema map. */
export type RowReflection =
  | { kind: 'exact'; condition: Condition }
  | { kind: 'requiresCheck'; path: string; reason: string };

class RequiresCheck extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(reason);
  }
}

const refuse = (path: string, reason: string): never => {
  throw new RequiresCheck(path, reason);
};

const exact = { caseInsensitive: false, fuzzy: false } as const;
const segment = (name: string) =>
  dottedPath.test(name) && !name.includes('.') && !(name in Object.prototype);
const group = (kind: 'all' | 'any', terms: Condition[]): Condition => {
  const unit = kind === 'all';
  if (terms.includes(!unit)) return !unit;
  const flat = terms.flatMap((term): Condition[] => {
    if (typeof term === 'boolean') return [];
    if (kind === 'all' && 'all' in term) return term.all;
    if (kind === 'any' && 'any' in term) return term.any;
    return [term];
  });
  if (flat.length < 2) return flat[0] ?? unit;
  const unique = uniqBy(flat, (term) => JSON.stringify(term));
  if (unique.length === 1) return unique[0];
  return unit ? { all: unique } : { any: unique };
};
const conditions = {
  unit: true,
  none: false,
  any: (branches: Iterable<() => Condition>) =>
    group(
      'any',
      Array.from(branches, (read) => read()),
    ),
};

type Position = {
  at: Pick<LensesAtRow, 'resource' | 'under'>;
  actor: PermixLike;
  path: string;
  depth: number;
};

/** Reflect a positive policy without inventing a row. Unsupported arms invalidate the whole answer. */
export const reflectAction = (
  schemaMap: ResolvedSchemaMap,
  actor: PermixLike,
  resource: string,
  action: string,
  additionalRules: AdditionalRules | undefined,
): RowReflection => {
  const id = idField();
  const active = new Set<string>();
  let remaining = 16_384;
  const spend = ({ path, depth }: Position, cost = 1) => {
    remaining -= cost;
    if (depth > 64 || remaining < 0) refuse(path, 'reflection limit exceeded');
  };

  const textCost = (text: string) => 1 + Math.floor(text.length / 64);

  const column = (pos: Position, name: string) => {
    spend(pos, textCost(name));
    const { at, path } = pos;
    const field = fieldOfResource(schemaMap, at.resource, name);
    if (
      !segment(name) ||
      field?.kind !== 'scalar' ||
      !field.isRequired ||
      field.isList !== false ||
      skipsHydration(field) ||
      pseudoFieldsOf(schemaMap, at.resource).has(name)
    )
      return refuse(path, `expected a required scalar column for ${name}`);
    return field.type;
  };

  const requireId = (pos: Position) => {
    if (column(pos, id) !== 'String') refuse(pos.path, 'grants require a string key');
  };

  const predicate = (pos: Position, rule: Condition): Condition => {
    spend(pos);
    if (typeof rule === 'boolean') return rule;
    if ('error' in rule && typeof rule.error !== 'string')
      return refuse(pos.path, 'unsupported rule metadata');
    const child = (term: Condition) => predicate({ ...pos, depth: pos.depth + 1 }, term);
    if ('all' in rule || 'any' in rule) {
      const terms = 'all' in rule ? rule.all : rule.any;
      spend(pos, terms.length);
      return group('all' in rule ? 'all' : 'any', terms.map(child));
    }
    if (
      !('operator' in rule && 'field' in rule && typeof rule.field === 'string' && 'value' in rule)
    )
      return refuse(pos.path, 'expected a literal comparison');
    if (
      Object.getOwnPropertyNames(rule).some(
        (key) => !['field', 'operator', 'value', 'error', 'caseInsensitive', 'fuzzy'].includes(key),
      ) ||
      ('caseInsensitive' in rule && rule.caseInsensitive) ||
      ('fuzzy' in rule && rule.fuzzy)
    )
      return refuse(pos.path, 'unsupported comparison options');
    const { field, operator, value } = rule;
    const type = column(pos, field);
    if (type === 'Boolean' && operator === Operator.equals && typeof value === 'boolean')
      return { field, operator, value };
    if (type === 'String' && operator === Operator.equals && typeof value === 'string') {
      spend(pos, textCost(value));
      return { field, operator, value, ...exact };
    }
    if (type === 'String' && operator === Operator.in && Array.isArray(value) && value.length) {
      spend(pos, value.length);
      const values: string[] = [];
      for (const item of value) {
        if (typeof item !== 'string') return refuse(pos.path, 'expected string literals');
        spend(pos, textCost(item));
        values.push(item);
      }
      return { field, operator, value: values, ...exact };
    }
    return refuse(pos.path, 'unsupported comparison');
  };

  const follow = (pos: Position, rel: string): Position => {
    spend(pos, textCost(rel));
    let current = pos;
    for (const name of rel.split('.')) {
      const { at, path, depth } = current;
      spend(current);
      const relation = relationOf(schemaMap, at.resource, name);
      const field = fieldOfResource(schemaMap, at.resource, name);
      if (!segment(name) || !relation || relation.kinds || field?.isList !== false)
        return refuse(path, `unsupported relation ${name}`);
      let landed: Position['at'] = { resource: relation.resource };
      if (at.under) {
        const next = walkRelationPath(
          schemaMap,
          lensesAtRow(schemaMap, at.resource, at.under),
          name,
          path,
        );
        if ('issues' in next) return refuse(path, `relation ${name} outside the lens`);
        landed = next.landed;
      }
      current = { ...current, at: landed, path: `${path}.${name}`, depth: depth + 1 };
      requireId(current);
    }
    return current;
  };

  const entitlement = (
    pos: Position,
    action: string,
    { anchor, where, owner }: Entitlement,
  ): Condition => {
    const { at, path } = pos;
    if (anchor.path !== undefined && (typeof anchor.path !== 'string' || !anchor.path))
      return refuse(path, 'invalid entitlement path');
    const end = anchor.path === undefined ? pos : follow(pos, anchor.path);
    if (end.at.resource !== anchor.resource || !anchor.id || typeof anchor.id !== 'string')
      return refuse(path, 'unsupported entitlement anchor');
    spend(pos, textCost(anchor.id));
    const field = anchor.path ? `${anchor.path}.${id}` : id;
    const anchored = { field, operator: Operator.equals, value: anchor.id, ...exact };
    if (
      where !== undefined &&
      (whyEntitlementWhereLeavesLens(schemaMap, at.resource, where) ||
        (at.under &&
          whyWhereLeavesLensAtRow(schemaMap, lensesAtRow(schemaMap, at.resource, at.under), where)))
    )
      return refuse(path, 'entitlement outside the lens');
    return group('all', [
      anchored,
      where === undefined ? true : predicate(pos, where),
      named({ ...pos, actor: owner, path: `${path}.owner`, depth: pos.depth + 1 }, action),
    ]);
  };

  const indexed = new Map<Record<string, ActionState>, Map<string, string[]>>();
  const grantIds = (pos: Position, table: Record<string, ActionState>) => {
    const cached = indexed.get(table);
    if (cached) return cached;
    const { path } = pos;
    const ids = new Map<string, string[]>();
    if (Object.getPrototypeOf(table) !== Object.prototype)
      return refuse(path, 'unsupported grant table');
    let prefix = '';
    let bucket: string[] | undefined;
    for (const name in table) {
      spend(pos, textCost(name));
      const actions = table[name];
      for (const key in actions) {
        spend(pos, textCost(key));
        if (typeof actions[key] !== 'boolean') return refuse(path, 'dynamic grant');
      }
      // Adjacent grants usually share a map and model. IDs may themselves contain colons.
      if (!bucket || !name.startsWith(prefix)) {
        const separator = name.indexOf(':', name.indexOf(':') + 1);
        if (separator < 0) continue;
        prefix = name.slice(0, separator + 1);
        bucket = ids.get(prefix) ?? [];
        ids.set(prefix, bucket);
      }
      bucket.push(name.slice(prefix.length));
    }
    indexed.set(table, ids);
    return ids;
  };

  const grants = (pos: Position, action: string, table: Record<string, ActionState>): Condition => {
    const {
      actor,
      at: { resource },
    } = pos;
    if (resource.indexOf(':') !== resource.lastIndexOf(':'))
      return refuse(pos.path, 'ambiguous resource key');
    const prefix = resource + ':';
    const ids = grantIds(pos, table).get(prefix) ?? [];
    if (Object.hasOwn(table, prefix)) return refuse(pos.path, 'empty grant key');
    if (actor.check(resource, action)) return true;
    const value = ids.filter((key) => {
      spend(pos, textCost(key));
      return actor.check(resource, action, key);
    });
    return value.length > 0 && { field: id, operator: Operator.in, value, ...exact };
  };

  const named = (pos: Position, action: string): Condition => {
    const { actor, at, path } = pos;
    const { resource } = at;
    spend(pos, textCost(path));
    const table = installedPermissions(actor);
    if (!table) return refuse(path, 'unknown or unsettled permission table');
    if (table.superadmin) return true;
    if (additionalRules || fieldOfResource(schemaMap, resource, 'permissionRules'))
      return refuse(path, 'rules depend on the record');
    requireId(pos);
    if (action === 'all' || action === 'any' || action in Object.prototype || action.includes('\0'))
      return refuse(path, 'reserved action');
    const key = `${permixId(actor)}\0${resource}\0${action}`;
    if (active.has(key)) return refuse(path, 'recursive permission');
    active.add(key);
    const condition = interpretAction<Condition>(
      schemaMap,
      resource,
      action,
      conditions,
      () => grants(pos, action, table.grants),
      (schema) => read(pos, schema),
      () => {
        const entries = entitlementsForAction(schemaMap, resource, action, (resource, implying) => {
          const held = table.held(resource, implying);
          spend(pos, 1 + held.length);
          return held;
        });
        return group(
          'any',
          entries.map((entry) => entitlement(pos, action, entry)),
        );
      },
    );
    active.delete(key);
    return condition;
  };

  const read = (pos: Position, rule: ActionRule): Condition => {
    spend(pos);
    const { at, path, depth } = pos;
    const next = { ...pos, depth: depth + 1 };
    return interpretRule<Condition>(rule, {
      algebra: conditions,
      group: (kind, rules) => {
        spend(pos, rules.length);
        return group(
          kind,
          rules.map((child) => read(next, child)),
        );
      },
      action: (name) => named({ ...next, path: `${path}.${name}` }, name),
      condition: (rule) => predicate(next, rule),
      related: ({ rel, action }) => {
        const target = follow(pos, rel);
        const child = named({ ...target, path: `${target.path}.${action}` }, action);
        return group('all', [
          { field: `${rel}.${id}`, operator: Operator.exists },
          prefixConditionFields(child, rel),
        ]);
      },
      item: ({ rel, condition }) => {
        const item = lensesAtListItem(schemaMap, at.resource, rel);
        if (at.under || !segment(rel) || !item) return refuse(path, 'unsupported list');
        const child = read({ ...next, at: item, path: `${path}.${rel}` }, condition);
        return { field: rel, arrayOperator: ArrayOperator.any, condition: child };
      },
    });
  };

  try {
    return {
      kind: 'exact',
      condition: named(
        { at: { resource }, actor, path: `${resource}.${action}`, depth: 0 },
        action,
      ),
    };
  } catch (error) {
    if (!(error instanceof RequiresCheck)) throw error;
    return { kind: 'requiresCheck', path: error.path, reason: error.message };
  }
};
