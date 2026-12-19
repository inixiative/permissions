import { own, separatedKey } from '@inixiative/field-map';
import type { Condition } from '@inixiative/json-rules';
import { castArray } from 'lodash-es';
import { createPermix } from 'permix';
import { entitlementProblem } from './entitlementProblem';
import { originOf, permixId } from './identity';
import { coversEntitlement } from './redundantEntitlements';
import type { Anchor, Entitlement, PermixLike } from './types';

export type ActionState<Action extends string = string> = Partial<
  Record<Action, boolean | ((data?: unknown) => boolean)>
>;

/** A grant: the actor holds `actions` on a resource, or on one row of it. Lives in the table. */
export type GrantEntry<Action extends string = string> = {
  resource: string;
  id?: string;
  actions: ActionState<Action>;
};

/**
 * An entitlement: `actions` on `resource`, acting from an anchor on the record's chain, narrowed
 * by `where` — plain json-rules over the record at that node, literals and record paths only;
 * whatever referred to the holder (its own id, its user) was written in when the grant was made.
 * Whoever granted it is the `owner` of the `setup` call that installs it, and at check time the
 * entitlement holds only if that owner's own table still allows the action on the record.
 */
export type EntitlementEntry<Action extends string = string> = {
  resource: string;
  anchor: Anchor;
  where?: Condition;
  actions: Partial<Record<Action, boolean>>;
  /** The app's id for the row this came from; `paths` reports it. Not part of what it grants. */
  ref?: string;
  /**
   * This row may grant below it: held on a record above a granted one, the grant check's first pass
   * counts it as a role on that record would count. The app sets it only on a row nothing narrows
   * (no `where`, and no lens or other limit the library cannot see); absent, the row is handed on
   * only as a copy. A marked copy of an unmarked row grants nothing below: the mark is asked of
   * every owner up the chain. Only the grant check reads it.
   */
  grantsBelow?: true;
};

export type PermissionEntry<Action extends string = string> =
  | GrantEntry<Action>
  | EntitlementEntry<Action>;

export type SetupOptions = { replace?: boolean; owner?: PermixLike };

type PermissionState = Record<string, ActionState>;

const isEntitlement = (entry: PermissionEntry): entry is EntitlementEntry =>
  (entry as EntitlementEntry).anchor !== undefined;

const validate = (entry: PermissionEntry, owner: PermixLike | undefined): void => {
  if (!isEntitlement(entry)) {
    if ((entry as EntitlementEntry).where !== undefined)
      throw new Error('`where` needs `anchor`: an entitlement acts from an anchor');
    return;
  }
  const problem = entitlementProblem(entry);
  if (problem) throw new Error(problem);
  if (!owner)
    throw new Error('an entry with `anchor` needs setup(entries, { owner }): whoever granted it');
};

export type InstalledGrants = 'opaque' | 'callback' | 'all' | string[];

type EntryIndices = number | number[];

export type EntitlementAnchorIndex = {
  entries: readonly Entitlement[];
  /** `anchor.path` (`undefined` for self) → `anchor.resource` → `anchor.id` → entry index(es) in `entries`, in setup order. */
  byPath: ReadonlyMap<string | undefined, ReadonlyMap<string, ReadonlyMap<string, EntryIndices>>>;
};

type EntitlementBucket = {
  entries: Entitlement[];
  anchorIndex?: EntitlementAnchorIndex;
};

const indexEntitlementsByAnchor = (entries: readonly Entitlement[]): EntitlementAnchorIndex => {
  const byPath = new Map<string | undefined, Map<string, Map<string, EntryIndices>>>();
  for (let i = 0; i < entries.length; i++) {
    const { resource, id, path } = (entries[i] as Entitlement).anchor;
    let byResource = byPath.get(path);
    if (!byResource) {
      byResource = new Map();
      byPath.set(path, byResource);
    }
    let byId = byResource.get(resource);
    if (!byId) {
      byId = new Map();
      byResource.set(resource, byId);
    }
    const entryIndices = byId.get(id);
    if (entryIndices === undefined) {
      byId.set(id, i);
    } else if (typeof entryIndices === 'number') {
      byId.set(id, [entryIndices, i]);
    } else {
      entryIndices.push(i);
    }
  }
  return { entries, byPath };
};

const entitlementAnchorIndexReaders = new WeakMap<
  object,
  (resource: string, action: string) => EntitlementAnchorIndex | null
>();

/**
 * Look up the lazy anchor index for `(resource, action)` on a permix created by `createPermissions`:
 * - `undefined`: generic `PermixLike` (caller falls back to `permix.entitlements`)
 * - `null`: no entitlements for `(resource, action)` on this permix
 * - `EntitlementAnchorIndex`: indexed entitlements for this `(resource, action)` bucket.
 */
export const entitlementAnchorIndexOf = (
  permix: PermixLike,
  resource: string,
  action: string,
): EntitlementAnchorIndex | null | undefined =>
  entitlementAnchorIndexReaders.get(originOf(permix))?.(resource, action);

const grantReaders = new WeakMap<object, (resource: string, action: string) => InstalledGrants>();

/** Inspect the grants installed on a permix created by `createPermissions` without invoking callbacks. */
export const grantsOf = (permix: PermixLike, resource: string, action: string): InstalledGrants =>
  grantReaders.get(originOf(permix))?.(resource, action) ?? 'opaque';

// Mirrors permix's own checkWithRules: `'all'`/`'any'` read every own entry of the entity object,
// while any other action reads only that single key.
const evalActionState = (
  actions: ActionState | undefined,
  action: string,
): 'callback' | boolean => {
  if (!actions) return false;
  if (action === 'all' || action === 'any') {
    const values = Object.values(actions);
    if (values.some((value) => typeof value === 'function')) return 'callback';
    return action === 'any'
      ? values.some((value) => Boolean(value))
      : values.every((value) => Boolean(value));
  }
  const value = own(actions, action);
  if (typeof value === 'function') return 'callback';
  return Boolean(value);
};

export type Permix<Action extends string = string> = {
  check: (resource: string, action: Action, id?: string, data?: unknown) => boolean;
  setup: (
    perms: PermissionEntry<Action> | PermissionEntry<Action>[],
    options?: SetupOptions,
  ) => Promise<void>;
  entitlements: (resource: string, action: Action) => Entitlement[];
  setSuperadmin: (value: boolean) => void;
  isSuperadmin: () => boolean;
  getJSON: () => Record<string, Record<string, boolean>> | null;
};

export const createPermissions = <Action extends string = string>(): Permix<Action> => {
  const permix = createPermix<Record<string, { action: Action }>>();
  let isSuperadmin = false;
  let accumulated: PermissionState = {};
  const idGrants = new Map<string, Set<string>>();
  let entitlements = new Map<string, EntitlementBucket>();
  let granted = new Map<string, EntitlementEntry[]>();

  const handle: Permix<Action> = {
    check: (resource, action, id, data) => {
      if (isSuperadmin) return true;
      // Only probe entities we actually set up: an unregistered key makes permix log a spurious
      // "Incorrect entity name" warning on every deny (the engine probes speculatively). Gating on
      // `accumulated` is equivalent — an unregistered entity is never granted — and stays quiet.
      const hasGrant = (key: string) => key in accumulated && permix.check(key, action, data);
      // An id-keyed grant is checked first, then the resource-wide grant: a "read all documents"
      // grant (set up with no id) must still apply when checking a specific record id.
      if (id && hasGrant(`${resource}:${id}`)) return true;
      return hasGrant(resource);
    },
    setup: async (perms, options) => {
      const entries = castArray(perms);
      for (const entry of entries) validate(entry, options?.owner);
      if (options?.replace) {
        accumulated = {};
        idGrants.clear();
        entitlements = new Map();
        granted = new Map();
      }
      for (const entry of entries) {
        if (isEntitlement(entry)) {
          const { resource, anchor, where, actions, ref, grantsBelow } = entry;
          const owner = options?.owner as PermixLike;
          const snapshottedAnchor: Anchor = {
            resource: anchor.resource,
            id: anchor.id,
            ...(anchor.path === undefined ? {} : { path: anchor.path }),
          };
          const snapshottedEntry: EntitlementEntry = {
            resource,
            anchor: snapshottedAnchor,
            actions,
            ...(where === undefined ? {} : { where }),
            ...(ref === undefined ? {} : { ref }),
            ...(grantsBelow === true ? { grantsBelow } : {}),
          };
          // Two rows alike but for their ref are two rows.
          const same = separatedKey(
            String(permixId(owner)),
            resource,
            JSON.stringify(snapshottedAnchor),
            JSON.stringify(where),
            ref,
          );
          const alike = granted.get(same) ?? [];
          if (alike.some((held) => coversEntitlement(held, snapshottedEntry))) continue;
          granted.set(same, [...alike, snapshottedEntry]);
          const held: Entitlement = {
            anchor: snapshottedAnchor,
            where,
            actions,
            owner,
            ...(ref === undefined ? {} : { ref }),
            ...(grantsBelow === true ? { grantsBelow } : {}),
          };
          for (const [action, value] of Object.entries(actions)) {
            if (value !== true) continue;
            const key = separatedKey(resource, action);
            const bucket = entitlements.get(key);
            if (bucket) {
              bucket.entries.push(held);
              bucket.anchorIndex = undefined;
            } else {
              entitlements.set(key, { entries: [held] });
            }
          }
          continue;
        }
        const { resource, id, actions } = entry;
        const key = id ? `${resource}:${id}` : resource;
        // Merge, don't overwrite: successive setups for the same key are additive — e.g. a `read`
        // grant then a `manage` grant on `organization:o1` must leave both actions in place.
        accumulated[key] = { ...accumulated[key], ...actions };
        if (id) {
          let ids = idGrants.get(resource);
          if (!ids) {
            ids = new Set();
            idGrants.set(resource, ids);
          }
          ids.add(id);
        }
      }
      await permix.setup(accumulated as Parameters<typeof permix.setup>[0]);
    },
    entitlements: (resource, action) =>
      (entitlements.get(separatedKey(resource, action))?.entries ?? []).map((entry) => ({
        ...entry,
        anchor: { ...entry.anchor },
      })),
    setSuperadmin: (value) => {
      isSuperadmin = value;
    },
    isSuperadmin: () => isSuperadmin,
    getJSON: () => permix.dehydrate() as Record<string, Record<string, boolean>>,
  };

  entitlementAnchorIndexReaders.set(handle, (resource, action) => {
    const bucket = entitlements.get(separatedKey(resource, action));
    if (!bucket) return null;
    bucket.anchorIndex ??= indexEntitlementsByAnchor(bucket.entries);
    return bucket.anchorIndex;
  });

  grantReaders.set(handle, (resource, action) => {
    if (isSuperadmin) return 'all';
    const resourceLevel = evalActionState(own(accumulated, resource), action);
    if (resourceLevel === 'callback') return 'callback';
    if (resourceLevel) return 'all';
    const ids = idGrants.get(resource);
    if (!ids) return [];
    const matched: string[] = [];
    for (const id of ids) {
      const idLevel = evalActionState(own(accumulated, `${resource}:${id}`), action);
      if (idLevel === 'callback') return 'callback';
      if (idLevel) matched.push(id);
    }
    return matched;
  });

  return handle;
};
