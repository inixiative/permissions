import {
  ArrayOperator,
  andCondition,
  type Condition,
  listFields,
  orCondition,
  pathSegments,
  simplifyCondition,
} from '@inixiative/json-rules';
import { reflectCondition, stripCurrentScope } from '../reflectCondition';
import type { ResolvedSchemaMap } from '../schemaMap';
import { scopeToCurrentElement } from '../scopeToCurrentElement';
import { suppliedPathInBridgeData } from '../supplied';
import type { ActionRule, ListCheck, Row } from '../types';
import type { ActorRequirement } from './requirementAlgebra';

/**
 * Reflect a supplied `ListCheck` (`actor:User.devices` or a `oneToMany` supplied bridge like
 * `actor:User.security:Membership`) into either:
 * - `'given'` when every supplied model along `rule.rel` and every joined supplied bridge read
 *   inside `rule.condition` is given in `bridgeData` (caller evaluates `holdsOnSuppliedList`);
 * - or a symbolic `ActorRequirement` (`false` or `{ rule: ArrayCondition }`).
 */
export const reflectSuppliedList = <R extends string>(
  schemaMap: ResolvedSchemaMap,
  bridgeData: Record<string, Row[]> | undefined,
  resource: R,
  rule: ListCheck,
): 'given' | ActorRequirement<R> => {
  const [head, ...rest] = pathSegments(stripCurrentScope(rule.rel));
  const listPath = head
    ? suppliedPathInBridgeData(schemaMap, bridgeData, head, rest, true)
    : { given: false };
  const itemModel = listPath.given ? listPath.terminalModel : undefined;

  let allGiven = itemModel !== undefined;

  const reflectItem = (child: ActionRule, path: string): Condition => {
    if (typeof child === 'boolean') return child;
    if (child === null || typeof child !== 'object') return false;
    if ('rule' in child) {
      if (
        allGiven &&
        itemModel !== undefined &&
        !listFields(child.rule).every(
          (fieldPath) =>
            suppliedPathInBridgeData(
              schemaMap,
              bridgeData,
              itemModel,
              pathSegments(stripCurrentScope(fieldPath)),
              false,
            ).given,
        )
      ) {
        allGiven = false;
      }
      return reflectCondition(child.rule, {
        schemaMap,
        isKnownPath: () => false,
        knownRow: () => ({}),
        path,
      });
    }
    if ('any' in child)
      return orCondition(
        child.any.map((branch, index) => reflectItem(branch, `${path}.any[${index}]`)),
      );
    if ('all' in child)
      return andCondition(
        child.all.map((branch, index) => reflectItem(branch, `${path}.all[${index}]`)),
      );
    return false;
  };

  const rawItemCondition = reflectItem(rule.condition, `${resource}.${rule.rel}`);
  if (allGiven) return 'given';
  const itemCondition = simplifyCondition(rawItemCondition);
  if (itemCondition === false) return false;
  return {
    rule: {
      field: rule.rel,
      arrayOperator: ArrayOperator.any,
      condition: scopeToCurrentElement(itemCondition),
    } as Condition,
  };
};
