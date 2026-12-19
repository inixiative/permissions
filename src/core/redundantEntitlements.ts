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
    JSON.stringify(entry.anchor.id),
    entry.grantsBelow === true ? '1' : '0',
  );

/** `entries` without the redundant ones: the first of identical entries, and none another covers. */
export const withoutRedundantEntitlements = <E extends EntitlementEntry>(entries: E[]): E[] => {
  if (entries.length <= 1) return [...entries];
  const buckets = new Map<string, number[]>();
  for (let i = 0; i < entries.length; i++) {
    const key = redundancyBucketKey(entries[i] as E);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(i);
    else buckets.set(key, [i]);
  }
  let dropped: Set<number> | undefined;
  for (const indices of buckets.values()) {
    if (indices.length === 1) continue;
    for (const i of indices) {
      const entry = entries[i] as E;
      const isRedundant = indices.some((j) => {
        if (i === j) return false;
        const other = entries[j] as E;
        return coversEntitlement(other, entry) && (!coversEntitlement(entry, other) || j < i);
      });
      if (isRedundant) {
        if (!dropped) dropped = new Set();
        dropped.add(i);
      }
    }
  }
  return dropped ? entries.filter((_, i) => !dropped.has(i)) : [...entries];
};
