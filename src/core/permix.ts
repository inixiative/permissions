import type { Condition } from '@inixiative/json-rules';
import { castArray } from 'lodash-es';
import { createPermix } from 'permix';
import { entitlementProblem } from './entitlementProblem';
import { permixId } from './identity';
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

type InstalledPermissions = {
  grants: PermissionState;
  held: (resource: string, action: string) => readonly Entitlement[];
  superadmin: boolean;
};

const installedByPermix = new WeakMap<object, () => InstalledPermissions | undefined>();

// why: dehydrate loses callbacks and entitlements. Only the original check can vouch for its table.
export const installedPermissions = (permix: PermixLike) => installedByPermix.get(permix)?.();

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

/**
 * A thin, role-agnostic wrapper over `permix`. Holds the actor's granted actions (keyed by
 * `resource` or `resource:id`), its entitlements (kept beside the table, each with the table of
 * whoever granted it), and a superadmin bypass. Who is acting is not held here: the check reads it
 * from the supplied rows of its call's `data`.
 * App code populates it from roles/entitlements (hydration stays app-side); the rebac
 * {@link makeRebacCheck} engine reads it back through the {@link PermixLike} slice.
 */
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
  let entitlements = new Map<string, Entitlement[]>();
  let granted = new Map<string, EntitlementEntry[]>();

  let activeSetups = 0;
  let setupFailed = false;
  const held = (resource: string, action: string) =>
    entitlements.get(`${resource}\0${action}`) ?? [];

  const handle: Permix<Action> = {
    check: (resource, action, id, data) => {
      if (isSuperadmin) return true;
      // Only probe entities we actually set up: an unregistered key makes permix log a spurious
      // "Incorrect entity name" warning on every deny (the engine probes speculatively). Gating on
      // `accumulated` is equivalent — an unregistered entity is never granted — and stays quiet.
      const granted = (key: string) => key in accumulated && permix.check(key, action, data);
      // An id-keyed grant is checked first, then the resource-wide grant: a "read all documents"
      // grant (set up with no id) must still apply when checking a specific record id.
      if (id && granted(`${resource}:${id}`)) return true;
      return granted(resource);
    },
    setup: async (perms, options) => {
      const entries = castArray(perms);
      for (const entry of entries) validate(entry, options?.owner);
      activeSetups++;
      try {
        if (options?.replace) {
          accumulated = {};
          entitlements = new Map();
          granted = new Map();
        }
        for (const entry of entries) {
          if (isEntitlement(entry)) {
            const { resource, anchor, where, actions, ref, grantsBelow } = entry;
            const owner = options?.owner as PermixLike;
            // Two rows alike but for their ref are two rows.
            const same = `${permixId(owner)}\0${resource}\0${JSON.stringify(anchor)}\0${JSON.stringify(where)}\0${ref ?? ''}`;
            const alike = granted.get(same) ?? [];
            if (alike.some((held) => coversEntitlement(held, entry))) continue;
            granted.set(same, [...alike, entry]);
            const held: Entitlement = {
              anchor,
              where,
              actions,
              owner,
              ...(ref === undefined ? {} : { ref }),
              ...(grantsBelow === true ? { grantsBelow } : {}),
            };
            for (const [action, value] of Object.entries(actions)) {
              if (value !== true) continue;
              const key = `${resource}\0${action}`;
              const list = entitlements.get(key);
              if (list) list.push(held);
              else entitlements.set(key, [held]);
            }
            continue;
          }
          const { resource, id, actions } = entry;
          const key = id ? `${resource}:${id}` : resource;
          // Merge, don't overwrite: successive setups for the same key are additive — e.g. a `read`
          // grant then a `manage` grant on `organization:o1` must leave both actions in place.
          accumulated[key] = { ...accumulated[key], ...actions };
        }
        await permix.setup(accumulated as Parameters<typeof permix.setup>[0]);
        setupFailed = false;
      } catch (error) {
        setupFailed = true;
        throw error;
      } finally {
        activeSetups--;
      }
    },
    entitlements: (resource, action) => [...held(resource, action)],
    setSuperadmin: (value) => {
      isSuperadmin = value;
    },
    isSuperadmin: () => isSuperadmin,
    getJSON: () => permix.dehydrate() as Record<string, Record<string, boolean>>,
  };
  const { check, isSuperadmin: bypass, entitlements: readHeld } = handle;
  installedByPermix.set(handle, () => {
    if (
      activeSetups > 0 ||
      setupFailed ||
      Object.getOwnPropertyDescriptor(handle, 'check')?.value !== check ||
      Object.getOwnPropertyDescriptor(handle, 'isSuperadmin')?.value !== bypass ||
      Object.getOwnPropertyDescriptor(handle, 'entitlements')?.value !== readHeld
    )
      return undefined;
    return { grants: accumulated, held, superadmin: isSuperadmin };
  });
  return handle;
};
