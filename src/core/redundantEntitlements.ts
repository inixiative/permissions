import { separatedKey } from '@inixiative/field-map';
import { isEqual } from 'lodash-es';
import { actionsEntryHolds } from './actionsEntryHolds';
import type { EntitlementEntry } from './permix';

/** Whether `held` makes `entry` redundant: identical (`grantsBelow` included) aside from `held` holding every action `entry` does. */
export const coversEntitlement = (held: EntitlementEntry, entry: EntitlementEntry): boolean =>
  held.resource === entry.resource &&
  held.anchor.id === entry.anchor.id &&
  held.anchor.resource === entry.anchor.resource &&
  held.anchor.path === entry.anchor.path &&
  (held.grantsBelow === true) === (entry.grantsBelow === true) &&
  isEqual(held.anchor, entry.anchor) &&
  isEqual(held.where, entry.where) &&
  actionsEntryHolds(entry).every((action) => held.actions[action] === true);

const redundancyBucketKey = (entry: EntitlementEntry): string =>
  separatedKey(
    entry.resource,
    entry.anchor.resource,
    entry.anchor.path === undefined ? 'U' : `P:${entry.anchor.path}`,
    entry.anchor.id,
    entry.grantsBelow === true ? '1' : '0',
  );

/** `entries` without the redundant ones: the first of identical entries, and none another covers. */
export const withoutRedundantEntitlements = <E extends EntitlementEntry>(entries: E[]): E[] => {
  if (entries.length <= 1) return [...entries];
  const buckets = new Map<string, { entry: E; index: number }[]>();
  const bucketForIndex: { entry: E; index: number }[][] = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as E;
    const key = redundancyBucketKey(entry);
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = [];
      buckets.set(key, bucket);
    }
    bucket.push({ entry, index: i });
    bucketForIndex[i] = bucket;
  }
  const kept: E[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as E;
    const bucket = bucketForIndex[i] as { entry: E; index: number }[];
    if (bucket.length === 1) {
      kept.push(entry);
      continue;
    }
    const isRedundant = bucket.some(
      ({ entry: other, index: j }) =>
        i !== j && coversEntitlement(other, entry) && (!coversEntitlement(entry, other) || j < i),
    );
    if (!isRedundant) kept.push(entry);
  }
  return kept;
};
