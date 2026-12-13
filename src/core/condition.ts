import { type RowReflection, reflectAction } from './reflectAction';
import type { SchemaMap } from './schemaMap';
import type { CheckOptions, PermixLike, Subject } from './types';
import { makeCheckedMap } from './walker';

export type { RowReflection } from './reflectAction';

export type RebacCondition<R extends string = string> = (
  permix: PermixLike,
  subject: Pick<Subject<R>, 'resource'> & { record?: never; bridgeData?: never },
  action: string,
) => RowReflection;

/** Build a function that describes the rows a named action admits for one actor.
 * Pass the same schema and options as makeRebacCheck. The row stays unbound.
 */
export const makeRebacCondition = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: CheckOptions = {},
): RebacCondition<R> => {
  const checkedMap = makeCheckedMap(schemaMap);
  return (permix, subject, action) => {
    if ('record' in subject || 'bridgeData' in subject)
      throw new TypeError('toCondition takes a resource without a record or bridgeData');
    if (typeof action !== 'string') throw new TypeError('toCondition takes a named action');
    const { resource } = subject;
    return reflectAction(checkedMap(resource), permix, resource, action, additionalRules);
  };
};
