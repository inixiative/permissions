import { lensesAtRow } from '../lens';
import { relationOf } from '../relations';
import { walkRelationPath } from '../ruleReads';
import {
  consumeBudget,
  isSingleSegmentName,
  type ReflectionContext,
  type ReflectionPosition,
  refuse,
  textCost,
} from './context';
import { requireStringId } from './reflectCondition';

export const followToOneRelationPath = (
  context: ReflectionContext,
  position: ReflectionPosition,
  relationPath: string,
): ReflectionPosition => {
  consumeBudget(context, position, textCost(relationPath));
  let current = position;
  for (const name of relationPath.split('.')) {
    const { at, path, depth } = current;
    consumeBudget(context, current);
    const relation = relationOf(context.schemaMap, at.resource, name);
    if (!isSingleSegmentName(name) || !relation || relation.kinds)
      return refuse(path, `unsupported relation ${name}`);
    let landed: ReflectionPosition['at'] = { resource: relation.resource };
    // why: at root, relationOf already enforces followed to-one hops without expanding unrelated deep trees.
    if (at.under) {
      const next = walkRelationPath(
        context.schemaMap,
        lensesAtRow(context.schemaMap, at.resource, at.under),
        name,
        path,
      );
      if ('issues' in next) return refuse(path, `relation ${name} outside the lens`);
      landed = next.landed;
    }
    current = { ...current, at: landed, path: `${path}.${name}`, depth: depth + 1 };
    requireStringId(context, current);
  }
  return current;
};
