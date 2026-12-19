import { isEqual } from 'lodash-es';
import { actionsEntryHolds } from './actionsEntryHolds';
import type { EntitlementEntry } from './permix';

/** True when `held` grants everything `entry` grants — same resource, anchor, `where` and `grantsBelow`, and every action `entry` holds. */
export const coversEntitlement = (held: EntitlementEntry, entry: EntitlementEntry): boolean => {
  if (held.resource !== entry.resource) return false;
  if ((held.grantsBelow === true) !== (entry.grantsBelow === true)) return false;
  if (held.anchor.id !== entry.anchor.id || held.anchor.resource !== entry.anchor.resource)
    return false;
  if (held.anchor.path !== entry.anchor.path) return false;
  if (!isEqual(held.anchor, entry.anchor) || !isEqual(held.where, entry.where)) return false;
  const heldActions = actionsEntryHolds(held);
  return actionsEntryHolds(entry).every((action) => heldActions.includes(action));
};

/** Drop any entry another covers; of identical ones keep the first. Order is preserved. */
export const withoutRedundantEntitlements = <E extends EntitlementEntry>(entries: E[]): E[] => {
  if (entries.length <= 1) return [...entries];
  const buckets = new Map<string, number[]>();
  const dropped = new Set<number>();
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i] as E;
    const key = JSON.stringify([
      entry.resource,
      entry.anchor.resource,
      entry.anchor.path ?? null,
      entry.anchor.id,
      entry.grantsBelow === true,
    ]);
    const bucket = buckets.get(key) ?? [];
    if (bucket.some((j) => coversEntitlement(entries[j] as E, entry))) {
      dropped.add(i);
      continue;
    }
    const kept = bucket.filter((j) => {
      const covered = coversEntitlement(entry, entries[j] as E);
      if (covered) dropped.add(j);
      return !covered;
    });
    kept.push(i);
    buckets.set(key, kept);
  }
  return dropped.size ? entries.filter((_, i) => !dropped.has(i)) : [...entries];
};
