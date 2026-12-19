import { createPermissions, type PermissionEntry, type Permix } from '../../core/permix';
import type { PermixLike } from '../../core/types';

/**
 * A holder's permissions as data: groups of entries, each either grants on the holder (`owner`
 * omitted) or entitlements backed by another `Permissions` (`owner` present).
 */
export type Permissions<Action extends string = string> = {
  entries: PermissionEntry<Action>[];
  owner?: Permissions;
}[];

const building = Symbol('building');
const activeBuiltOwnerMaps = new WeakSet<BuiltOwners>();

/** Owners built in one call or sequential calls, by the `Permissions` object they were built from. */
export type BuiltOwners = Map<Permissions, PermixLike | typeof building>;

const applyPermissionGroups = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners,
  addedOwners: Permissions[],
): Promise<Set<Permissions> | undefined> => {
  let openCycles: Set<Permissions> | undefined;
  for (const { entries, owner } of permissions) {
    if (!owner) {
      await permix.setup(entries);
      continue;
    }
    const builtOwner = await permixOfOwner(owner, built, addedOwners);
    if (builtOwner.openCycles) {
      if (!openCycles) openCycles = builtOwner.openCycles;
      else for (const ancestor of builtOwner.openCycles) openCycles.add(ancestor);
    }
    await permix.setup(entries, { owner: builtOwner.permix });
  }
  return openCycles;
};

const permixOfOwner = async (
  owner: Permissions,
  built: BuiltOwners,
  addedOwners: Permissions[],
): Promise<{ permix: PermixLike; openCycles?: Set<Permissions> }> => {
  const held = built.get(owner);
  if (held === building) return { permix: createPermissions(), openCycles: new Set([owner]) };
  if (held) return { permix: held };
  built.set(owner, building);
  addedOwners.push(owner);
  const permix = createPermissions();
  const openCycles = await applyPermissionGroups(permix, owner, built, addedOwners);
  const closedHere = openCycles?.delete(owner) ?? false;
  // Don't cache `owner` when it sits on a cycle (either closing one here or still depending on an
  // ancestor's `building` stub); callers strictly above a closed cycle see `openCycles` empty and
  // still cache normally.
  if (closedHere || openCycles?.size) built.delete(owner);
  else built.set(owner, permix);
  return openCycles?.size ? { permix, openCycles } : { permix };
};

/**
 * Applies each group. An owner reached more than once (two delegates of one owner, the two sides
 * of a diamond) is built once per call when it is the same `Permissions` object, so a chain
 * reached along many paths is never rebuilt per path. An owner reached again while it is still
 * being built is a cycle in the data: that edge backs nothing, and cyclic builds are not cached
 * into `built` (while acyclic owners above a closed cycle still cache). A shared `BuiltOwners` map
 * may be reused across sequential calls in one batch, never across concurrent calls.
 */
export const applyPermissions = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<void> => {
  if (activeBuiltOwnerMaps.has(built)) {
    throw new Error(
      'BuiltOwners map cannot be shared across concurrent applyPermissions/permixOf calls: build owners sequentially within a batch',
    );
  }
  activeBuiltOwnerMaps.add(built);
  const addedOwners: Permissions[] = [];
  try {
    await applyPermissionGroups(permix, permissions, built, addedOwners);
  } catch (error) {
    for (const owner of addedOwners) built.delete(owner);
    throw error;
  } finally {
    activeBuiltOwnerMaps.delete(built);
  }
};

export const permixOf = async <Action extends string = string>(
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<Permix<Action>> => {
  const permix = createPermissions<Action>();
  await applyPermissions(permix, permissions, built);
  return permix;
};
