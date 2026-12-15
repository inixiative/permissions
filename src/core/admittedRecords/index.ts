import type { Condition } from '@inixiative/json-rules';
import { withExactStrings } from '../exactStrings';
import type { SchemaMap } from '../schemaMap';
import type { CheckOptions, PermixLike, Subject } from '../types';
import { makeCheckedMap } from '../walker';
import { reflectAdmittedRecords } from './reflectRecords';

export { ReflectionRefusal } from './errors';

export type AdmittedRecordsSubject<R extends string = string> = Pick<
  Subject<R>,
  'resource' | 'bridgeData' | 'additionalRules'
> & { record?: never };

export type RebacAdmittedRecords<R extends string = string> = (
  permix: PermixLike,
  subject: AdmittedRecordsSubject<R>,
  action: string,
) => Condition;

/** Build a function that reflects the records of a resource a holder is admitted to act on.
 * Pass the same schema map and options as makeRebacCheck. Throws ReflectionRefusal when a policy
 * cannot be expressed as an exact condition without checking records.
 */
export const makeRebacAdmittedRecords = <R extends string = string>(
  schemaMap: SchemaMap<R>,
  { additionalRules }: CheckOptions<R> = {},
): RebacAdmittedRecords<R> => {
  const checkedMap = makeCheckedMap(schemaMap);
  return (permix, subject, action) => {
    if ('record' in subject)
      throw new TypeError('admittedRecords takes a subject without a record');
    if (typeof action !== 'string') throw new TypeError('admittedRecords takes a named action');
    const { resource, bridgeData, additionalRules: callAdditionalRules } = subject;
    return withExactStrings(() =>
      reflectAdmittedRecords(
        checkedMap(resource),
        permix,
        resource,
        action,
        [additionalRules, callAdditionalRules],
        bridgeData,
      ),
    );
  };
};
