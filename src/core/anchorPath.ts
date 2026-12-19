import { lensesAtRow, type PositionUnderListItem, whyRelationPathCannotBeWalked } from './lens';
import type { EntitlementEntry } from './permix';
import { idField, recordId } from './recordId';
import { ReflectionRefusal } from './reflectionErrors';
import { followedToOneRelationsOf, type Relation, relationOf } from './relations';
import type { ResolvedSchemaMap } from './schemaMap';
import type { Anchor, Row } from './types';

/** The schema relations along `anchor.path` from `resource` to `anchor.resource`, or null when any hop is missing or lands on another resource. */
export const anchorPathRelations = (
  schemaMap: ResolvedSchemaMap,
  resource: string,
  anchor: Anchor,
): { segment: string; relation: Relation }[] | null => {
  const segments = anchor.path ? anchor.path.split('.') : [];
  const hops: { segment: string; relation: Relation }[] = [];
  let current = resource;
  for (const segment of segments) {
    const relation = relationOf(schemaMap, current, segment);
    if (!relation) return null;
    hops.push({ segment, relation });
    current = relation.resource;
  }
  return current === anchor.resource ? hops : null;
};

/** The rows `segments` reaches from `row` by followed to-ones, start included; it stops at a missing one (with `kinds`, a kind its step does not admit). */
export const rowsAlongAnchorPath = <R extends string>(
  schemaMap: ResolvedSchemaMap,
  resource: R,
  row: Row,
  segments: readonly string[],
  kinds = false,
): { resource: R; row: Row }[] => {
  const steps = [{ resource, row }];
  for (const segment of segments) {
    const { resource: current, row: at } = steps[steps.length - 1] as { resource: R; row: Row };
    const relation = relationOf(schemaMap, current, segment);
    const next = at[segment];
    if (!relation || !next || typeof next !== 'object' || Array.isArray(next)) break;
    if (
      kinds &&
      relation.kinds &&
      !relation.kinds.values.includes(at[relation.kinds.field] as string)
    )
      break;
    steps.push({ resource: relation.resource, row: next as Row });
  }
  return steps;
};

export type ReachedAnchor = { resource: string; id: string };

/**
 * The `(resource, id)` anchor reached from `row` along `path` (`''` for self), enforcing
 * polymorphic `kinds`, `under` lenses, and `field`; or `null` when unreachable.
 */
export const anchorAtPath = <R extends string>(
  schemaMap: ResolvedSchemaMap<R>,
  resource: R,
  row: Row,
  path: string,
  field = idField(),
  under?: PositionUnderListItem,
): ReachedAnchor | null => {
  if (path === '') {
    const selfId = recordId(row, field);
    return selfId === undefined ? null : { resource, id: selfId };
  }
  if (
    under &&
    whyRelationPathCannotBeWalked(schemaMap, lensesAtRow(schemaMap, resource, under), path) !== null
  ) {
    return null;
  }
  const segments = path.split('.');
  const end = rowsAlongAnchorPath(schemaMap, resource, row, segments, true)[segments.length];
  if (!end) return null;
  const endId = recordId(end.row, field);
  return endId === undefined ? null : { resource: end.resource, id: endId };
};

/** The row `anchor` names, when `row`'s path along `anchor.path` reaches it (with `kinds`, each step one its relation admits); else undefined. */
export const anchorRowReachedFrom = <R extends string>(
  schemaMap: ResolvedSchemaMap,
  resource: R,
  row: Row,
  anchor: Anchor,
  kinds = false,
  field = idField(),
): Row | undefined => {
  const segments = anchor.path?.split('.') ?? [];
  const end = rowsAlongAnchorPath(schemaMap, resource, row, segments, kinds)[segments.length];
  return end?.resource === anchor.resource && recordId(end.row, field) === anchor.id
    ? end.row
    : undefined;
};

/** The hydrated rows above the records a granted entry reaches, by object; a self-anchored entry's own anchor left out. */
export const rowsAbove = <R extends string>(
  schemaMap: ResolvedSchemaMap,
  entry: EntitlementEntry,
  pseudoRecord: Row,
): ReadonlySet<Row> => {
  const rows = new Set<Row>();
  const anchorRow = anchorRowReachedFrom(
    schemaMap,
    entry.resource as R,
    pseudoRecord,
    entry.anchor,
  );
  if (!anchorRow) return rows;
  const climb = (current: R, row: Row) => {
    if (rows.has(row)) return;
    rows.add(row);
    for (const [name, relation] of followedToOneRelationsOf(schemaMap, current)) {
      const parent = row[name] as Row | null | undefined;
      if (parent && typeof parent === 'object' && !Array.isArray(parent))
        climb(relation.resource, parent);
    }
  };
  climb(entry.anchor.resource as R, anchorRow);
  if (entry.anchor.path === undefined) rows.delete(anchorRow);
  return rows;
};

/**
 * Every valid entitlement anchor reachable from `row` along followed to-one relations, enforcing
 * polymorphic `kinds`, `under`'s declared `down` tree, and `entitlementProblem`'s rule that a
 * pathed anchor lands on another resource (`relation.resource !== resource`). Throws
 * `ReflectionRefusal('cycle')` when the hydrated row contains an active-path data cycle.
 */
export const anchorsReachedFrom = <R extends string>(
  schemaMap: ResolvedSchemaMap<R>,
  resource: R,
  row: Row,
  field = idField(),
  under?: PositionUnderListItem,
): Anchor[] => {
  const anchors: Anchor[] = [];
  const rootLenses = under ? lensesAtRow(schemaMap, resource, under) : undefined;
  const onStack = new Set<Row>([row]);

  const selfId = recordId(row, field);
  if (selfId !== undefined) anchors.push({ resource, id: selfId });

  const visit = (currentResource: R, currentRow: Row, prefix: string) => {
    for (const [segment, relation] of followedToOneRelationsOf(schemaMap, currentResource)) {
      const next = currentRow[segment];
      if (!next || typeof next !== 'object' || Array.isArray(next)) continue;
      if (
        relation.kinds &&
        !relation.kinds.values.includes(currentRow[relation.kinds.field] as string)
      )
        continue;
      const nextPath = prefix ? `${prefix}.${segment}` : segment;
      if (rootLenses && whyRelationPathCannotBeWalked(schemaMap, rootLenses, nextPath) !== null)
        continue;
      const nextRow = next as Row;
      if (onStack.has(nextRow))
        throw new ReflectionRefusal(
          'cycle',
          `${resource}.${nextPath}`,
          `hydrated data cycle along \`${resource}.${nextPath}\` produces infinitely many entitlement anchor paths`,
        );
      const nextId = recordId(nextRow, field);
      if (nextId !== undefined && relation.resource !== resource)
        anchors.push({ resource: relation.resource, id: nextId, path: nextPath });
      onStack.add(nextRow);
      try {
        visit(relation.resource, nextRow, nextPath);
      } finally {
        onStack.delete(nextRow);
      }
    }
  };

  visit(resource, row, '');
  return anchors;
};
