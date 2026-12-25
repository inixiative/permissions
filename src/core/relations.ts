import { type RelationField, separatedKey, separatedKeyParts } from '@inixiative/field-map';
import type { LensNarrowing, ModelNarrowing } from '@inixiative/json-rules';
import { answerOnce } from './freezeThenJudgeOnce';
import {
  annotationKeys,
  dottedPath,
  permissionsAnnotation,
  skipsHydration,
  whyFieldIsNoPseudoField,
} from './permissionsAnnotation';
import {
  axesOfResource,
  axisOf,
  fieldOfResource,
  mapAndModelNamed,
  modelOfResource,
  modelsNamedIn,
  resourceLedToBy,
} from './resourceNames';
import type { FieldMapsWithPolymorphism, PolymorphicAxis } from './schemaMap';

/** A to-one relation the hydrator follows: where it leads, its key, and on a polymorphic record the kinds it admits. */
export type Relation<R extends string = string> = {
  resource: R;
  from: readonly string[];
  to: readonly string[];
  kinds: { field: string; values: string[] } | null;
};

/** A tree of relations in json-rules' spelling (`{ org: { relations: { creator: { relations: {} } } } }`). */
export type SpelledRelationTree = Record<string, ModelNarrowing>;

/** A list declared `/// @permissions(down: [...])`: the items' resource, their key back to the parent, and the declared paths. */
export type ListRelation<R extends string = string> = {
  resource: R;
  from: readonly string[];
  to: readonly string[];
  down: SpelledRelationTree;
};

type MapIndex = {
  lists: Map<string, ListRelation>;
  pseudoFields: Map<string, ReadonlySet<string>>;
  toOnes: Map<string, [string, Relation][]>;
  idColumns: Map<string, readonly string[]>;
  lenses: Map<string, LensNarrowing | null>;
  lensSizes: Map<string, number>;
};

const indexes = new WeakMap<FieldMapsWithPolymorphism, MapIndex>();

export const indexMap = (fieldMapsWithPolymorphism: FieldMapsWithPolymorphism): MapIndex => {
  const known = indexes.get(fieldMapsWithPolymorphism);
  if (known) return known;
  const index: MapIndex = {
    lists: new Map(),
    pseudoFields: new Map(),
    toOnes: new Map(),
    idColumns: new Map(),
    lenses: new Map(),
    lensSizes: new Map(),
  };
  indexes.set(fieldMapsWithPolymorphism, index);
  try {
    indexAnnotations(fieldMapsWithPolymorphism, index);
  } catch (error) {
    indexes.delete(fieldMapsWithPolymorphism);
    throw error;
  }
  return index;
};

// why: field-map keeps a malformed annotation value without complaint, so every one is read strictly here
const indexAnnotations = (
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  index: MapIndex,
) => {
  for (const resource of modelsNamedIn(fieldMapsWithPolymorphism.fieldMaps)) {
    const model = mapAndModelNamed(resource).modelName;
    const fields = modelOfResource(fieldMapsWithPolymorphism, resource)?.fields ?? {};
    const pseudoFields = new Set<string>();
    for (const [name, field] of Object.entries(fields)) {
      const annotation = permissionsAnnotation(field);
      if (!annotation) continue;
      const at = `${model}.${name} @permissions`;
      if (!Object.keys(annotation).length) throw new Error(`${at}: no \`key: value\` read`);
      const unknown = Object.keys(annotation).find((key) => !annotationKeys.includes(key));
      if (unknown) throw new Error(`${at}: unknown key \`${unknown}\``);
      if ('hydrate' in annotation && typeof annotation.hydrate !== 'boolean')
        throw new Error(`${at}: \`hydrate\` is true or false`);
      if ('down' in annotation && annotation.hydrate === false)
        throw new Error(`${at}: \`down\` loads the list, \`hydrate: false\` says not to`);
      if ('down' in annotation)
        index.lists.set(
          separatedKey(resource, name),
          listDeclaredByDown(fieldMapsWithPolymorphism, resource, name, annotation.down),
        );
      if ('pseudoField' in annotation) {
        const problem = whyFieldIsNoPseudoField(
          fieldMapsWithPolymorphism,
          resource,
          name,
          annotation.pseudoField,
        );
        if (problem) throw new Error(`${at}: \`pseudoField\` ${problem}`);
        pseudoFields.add(name);
      }
    }
    if (pseudoFields.size) index.pseudoFields.set(resource, pseudoFields);
  }
};

const listDeclaredByDown = (
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: string,
  name: string,
  down: unknown,
): ListRelation => {
  const model = mapAndModelNamed(resource).modelName;
  const at = `${model}.${name} @permissions`;
  const field = fieldOfResource(fieldMapsWithPolymorphism, resource, name);
  if (field?.kind !== 'object' || !field.isList)
    throw new Error(`${at}: \`down\` sits on a list relation`);
  const item = resourceLedToBy(resource, field);
  if (!modelOfResource(fieldMapsWithPolymorphism, item))
    throw new Error(`${at}: ${field.type} is not a model of its map`);
  const back = Object.entries(
    modelOfResource(fieldMapsWithPolymorphism, item)?.fields ?? {},
  ).filter((entry): entry is [string, RelationField] => {
    const other = entry[1];
    return (
      other.kind === 'object' &&
      !other.isList &&
      other.type === model &&
      Boolean(other.fromFields?.length) &&
      (!field.relationName || !other.relationName || other.relationName === field.relationName)
    );
  });
  const [inverse] = back;
  if (back.length !== 1 || !inverse)
    throw new Error(
      `${at}: ${field.type} needs exactly one foreign key back to ${model} (found ${back.length}); an implicit many-to-many has none`,
    );
  if (
    !Array.isArray(down) ||
    down.some((path) => typeof path !== 'string' || !dottedPath.test(path))
  )
    throw new Error(
      `${at}: \`down\` is a list of dotted relation paths, \`[chatMember.shopper, chatMember.staffUser]\`, got ${JSON.stringify(down)}`,
    );
  const tree: SpelledRelationTree = {};
  for (const path of (down as string[]).map((dotted) => dotted.split('.'))) {
    let branch = tree;
    let current = item;
    for (const [depth, segment] of path.entries()) {
      const relation = followedToOneRelationOrWhyNot(fieldMapsWithPolymorphism, current, segment);
      if (typeof relation === 'string')
        throw new Error(`${at}: \`${path.join('.')}\`: ${relation}`);
      if (depth === 0 && segment === inverse[0])
        throw new Error(`${at}: \`${path.join('.')}\` goes back up the list it came down`);
      const next: ModelNarrowing = branch[segment] ?? { relations: {} };
      branch[segment] = next;
      branch = next.relations as SpelledRelationTree;
      current = relation.resource;
    }
  }
  return {
    resource: item,
    from: inverse[1].fromFields ?? [],
    to: inverse[1].toFields ?? [],
    down: tree,
  };
};

/** The declared list `segment` of `resource`, or null: an undeclared list is never crossed. */
export const listOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
  segment: string,
): ListRelation<R> | null =>
  (indexMap(fieldMapsWithPolymorphism).lists.get(separatedKey(resource, segment)) as
    | ListRelation<R>
    | undefined) ?? null;

/** The declared lists of `resource`, by field name. */
export const listsOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
): [string, ListRelation<R>][] =>
  [...indexMap(fieldMapsWithPolymorphism).lists].flatMap(([key, list]) => {
    const [of, name] = separatedKeyParts(key) as [string, string];
    return of === resource ? [[name, list as ListRelation<R>] as [string, ListRelation<R>]] : [];
  });

export const pseudoFieldsOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
): ReadonlySet<string> =>
  indexMap(fieldMapsWithPolymorphism).pseudoFields.get(resource) ?? new Set();

const kindsWhoseForeignKeysAre = (axes: readonly PolymorphicAxis[], columns: readonly string[]) => {
  for (const axis of axes) {
    const values = Object.entries(axis.fkMap)
      .filter(([, fks]) => fks?.length && columns.every((column) => fks.includes(column)))
      .map(([value]) => value);
    if (values.length) return { field: axis.field, values };
  }
  return null;
};

const followedToOneRelations = new WeakMap<MapIndex, Map<string, Relation | string>>();

/** `segment` of `resource` as a relation the hydrator follows, or why it is not one; answered once per map. */
export const followedToOneRelationOrWhyNot = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
  segment: string,
): Relation<R> | string =>
  answerOnce(
    followedToOneRelations,
    indexMap(fieldMapsWithPolymorphism),
    separatedKey(resource, segment),
    () => {
      const field = fieldOfResource(fieldMapsWithPolymorphism, resource, segment);
      const at = `\`${resource}.${segment}\``;
      if (field?.kind !== 'object' || field.isList) return `${at} is not a to-one relation`;
      const led = resourceLedToBy(resource, field);
      if (skipsHydration(field))
        return `${at} is \`hydrate: false\`: nothing loads it; drop the annotation or read it from \`${led}\``;
      if (!field.fromFields?.length)
        return `${at} keeps its foreign key on \`${led}\`: nothing loads it; write the rule on \`${led}\`, or hold the key on this model`;
      if (!modelOfResource(fieldMapsWithPolymorphism, led))
        return `${at} leads to \`${led}\`, which is not a model of its map: nothing loads it`;
      return {
        resource: led,
        from: field.fromFields,
        to: field.toFields ?? [],
        kinds: kindsWhoseForeignKeysAre(
          axesOfResource(fieldMapsWithPolymorphism, resource),
          field.fromFields,
        ),
      };
    },
  ) as Relation<R> | string;

export const relationOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
  segment: string,
): Relation<R> | null => {
  const relation = followedToOneRelationOrWhyNot(fieldMapsWithPolymorphism, resource, segment);
  return typeof relation === 'string' ? null : relation;
};

/** Every to-one relation of `resource` the hydrator follows, by field name. */
export const followedToOneRelationsOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
): [string, Relation<R>][] => {
  const { toOnes } = indexMap(fieldMapsWithPolymorphism);
  if (!toOnes.has(resource))
    toOnes.set(
      resource,
      Object.keys(modelOfResource(fieldMapsWithPolymorphism, resource)?.fields ?? {}).flatMap(
        (name) => {
          const relation = relationOf(fieldMapsWithPolymorphism, resource, name);
          return relation ? [[name, relation] as [string, Relation]] : [];
        },
      ),
    );
  return toOnes.get(resource) as [string, Relation<R>][];
};

export const ownerRelationOf = <R extends string>(
  fieldMapsWithPolymorphism: FieldMapsWithPolymorphism,
  resource: R,
  field: string,
  value: string,
): string | undefined => {
  const columns = [...(axisOf(fieldMapsWithPolymorphism, resource, field)?.fkMap[value] ?? [])]
    .sort()
    .join(',');
  return followedToOneRelationsOf(fieldMapsWithPolymorphism, resource).find(
    ([, relation]) => [...relation.from].sort().join(',') === columns,
  )?.[0];
};
