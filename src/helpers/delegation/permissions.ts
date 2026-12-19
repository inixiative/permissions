import { createPermissions, type PermissionEntry, type Permix } from '../../core/permix';
import type { PermixLike } from '../../core/types';

/**
 * Permissions as data: groups of entries. A group without `owner` is permissions grants; a group
 * with one is entitlements, backed by the permissions of whoever granted them.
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
): Promise<void> => {
  for (const { entries, owner } of permissions)
    await permix.setup(
      entries,
      owner ? { owner: await ownerOf(owner, built, addedOwners) } : undefined,
    );
};

const ownerOf = async (
  owner: Permissions,
  built: BuiltOwners,
  addedOwners: Permissions[],
): Promise<PermixLike> => {
  const held = built.get(owner);
  if (held === building) return createPermissions();
  if (held) return held;
  built.set(owner, building);
  addedOwners.push(owner);
  const permix = createPermissions();
  await installPermissionGroups(permix, owner, built, addedOwners);
  built.set(owner, permix);
  return permix;
};

const withExclusiveBuiltOwners = async <T>(
  built: BuiltOwners,
  fn: (addedOwners: Permissions[]) => Promise<T>,
): Promise<T> => {
  if (activeBuiltOwners.has(built)) {
    throw new Error(
      'BuiltOwners map cannot be shared across concurrent installPermissions/permixOf calls: build owners sequentially within a batch',
    );
  }
  activeBuiltOwners.add(built);
  const addedOwners: Permissions[] = [];
  try {
    return await fn(addedOwners);
  } catch (error) {
    for (const owner of addedOwners) built.delete(owner);
    throw error;
  } finally {
    activeBuiltOwners.delete(built);
  }
};

/**
 * Installs each group. An owner reached more than once (two delegates of one owner, the two sides
 * of a diamond) is built once per install when it is the same `Permissions` object, so a chain
 * reached along many paths is never rebuilt per path. An owner reached again while it is still
 * being built is a loop in the data: that edge backs nothing. A shared `BuiltOwners` map may be
 * reused across sequential installs in one batch, never across concurrent calls.
 */
export const installPermissions = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<void> =>
  withExclusiveBuiltOwners(built, (addedOwners) =>
    installPermissionGroups(permix, permissions, built, addedOwners),
  );

export const permixOf = async <Action extends string = string>(
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<Permix<Action>> => {
  const permix = createPermissions<Action>();
  await installPermissions(permix, permissions, built);
  return permix;
};
