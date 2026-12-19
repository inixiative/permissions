import { createPermissions, type PermissionEntry, type Permix } from '../../core/permix';
import type { PermixLike } from '../../core/types';

/**
 * A holder's permissions as data: groups of entries, each either grants on the holder (`owner`
 * omitted) or entitlements backed by another permissions (`owner` present).
 */
export type Permissions<Action extends string = string> = {
  entries: PermissionEntry<Action>[];
  owner?: Permissions;
}[];

const building = Symbol('building');
const activeBuiltOwners = new WeakSet<BuiltOwners>();

/** Owners built in one install or sequential batch, by the `Permissions` object they were built from. */
export type BuiltOwners = Map<Permissions, PermixLike | typeof building>;

const installPermissionGroups = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners,
  addedOwners: Permissions[],
): Promise<boolean> => {
  let sawCycle = false;
  for (const { entries, owner } of permissions) {
    if (!owner) {
      await permix.setup(entries);
      continue;
    }
    const builtOwner = await ownerOf(owner, built, addedOwners);
    if (builtOwner.sawCycle) sawCycle = true;
    await permix.setup(entries, { owner: builtOwner.permix });
  }
  return sawCycle;
};

const ownerOf = async (
  owner: Permissions,
  built: BuiltOwners,
  addedOwners: Permissions[],
): Promise<{ permix: PermixLike; sawCycle: boolean }> => {
  const held = built.get(owner);
  if (held === building) return { permix: createPermissions(), sawCycle: true };
  if (held) return { permix: held, sawCycle: false };
  built.set(owner, building);
  addedOwners.push(owner);
  const permix = createPermissions();
  const sawCycle = await installPermissionGroups(permix, owner, built, addedOwners);
  // A cyclic build saw an empty `building` stub for an ancestor; don't cache the truncated owner.
  if (sawCycle) built.delete(owner);
  else built.set(owner, permix);
  return { permix, sawCycle };
};

/**
 * Installs each group. An owner reached more than once (two delegates of one owner, the two sides
 * of a diamond) is built once per install when it is the same `Permissions` object, so a chain
 * reached along many paths is never rebuilt per path. An owner reached again while it is still
 * being built is a loop in the data: that edge backs nothing, and cyclic builds are not cached into
 * `built`. A shared `BuiltOwners` map may be reused across sequential installs in one batch, never
 * across concurrent calls.
 */
export const installPermissions = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<void> => {
  if (activeBuiltOwners.has(built)) {
    throw new Error(
      'BuiltOwners map cannot be shared across concurrent installPermissions/permixOf calls: build owners sequentially within a batch',
    );
  }
  activeBuiltOwners.add(built);
  const addedOwners: Permissions[] = [];
  try {
    await installPermissionGroups(permix, permissions, built, addedOwners);
  } catch (error) {
    for (const owner of addedOwners) built.delete(owner);
    throw error;
  } finally {
    activeBuiltOwners.delete(built);
  }
};

export const permixOf = async <Action extends string = string>(
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<Permix<Action>> => {
  const permix = createPermissions<Action>();
  await installPermissions(permix, permissions, built);
  return permix;
};
