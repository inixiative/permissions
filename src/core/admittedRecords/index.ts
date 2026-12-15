import type { Condition } from '@inixiative/json-rules';
import type { SchemaMap } from '../schemaMap';
import type { CheckOptions, PermixLike, Subject } from '../types';
import { makeCheckedMap } from '../walker';
import { reflectAdmittedRecords } from './reflectRecords';

export { ReflectionRefusal } from './errors';

export type RebacAdmittedRecords<R extends string = string> = (
  permix: PermixLike,
  subject: Pick<Subject<R>, 'resource'> & { record?: never; bridgeData?: never },
  action: string,
) => Condition;

/** Build a function that reflects the records of a resource a holder is admitted to act on.
 * Pass the same schema map and options as makeRebacCheck. Throws ReflectionRefusal when a policy
 * cannot be expressed as an exact condition without checking records.
 */
export const makeRebacAdmittedRecords = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: CheckOptions = {},
): RebacAdmittedRecords<R> => {
  const checkedMap = makeCheckedMap(schemaMap);
  return (permix, subject, action) => {
    if ('record' in subject || 'bridgeData' in subject)
      throw new TypeError('admittedRecords takes a resource without a record or bridgeData');
    if (typeof action !== 'string') throw new TypeError('admittedRecords takes a named action');
    const { resource } = subject;
    return reflectAdmittedRecords(checkedMap(resource), permix, resource, action, additionalRules);
  };
};
