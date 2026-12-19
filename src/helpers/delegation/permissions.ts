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
const activeBuilds = new WeakSet<BuiltOwners>();

/** Owners built in one install, by the `Permissions` object they were built from. */
export type BuiltOwners = Map<Permissions, PermixLike | typeof building>;

const installEntries = async <Action extends string>(
  permix: Permix<Action>,
  permissions: Permissions<Action>,
  built: BuiltOwners,
): Promise<void> => {
  for (const { entries, owner } of permissions)
    await permix.setup(entries, owner ? { owner: await ownerOf(owner, built) } : undefined);
};

const buildPermix = async <Action extends string>(
  permissions: Permissions<Action>,
  built: BuiltOwners,
): Promise<Permix<Action>> => {
  const permix = createPermissions<Action>();
  await installEntries(permix, permissions, built);
  return permix;
};

const ownerOf = async (owner: Permissions, built: BuiltOwners): Promise<PermixLike> => {
  const held = built.get(owner);
  if (held === building) return createPermissions();
  if (held) return held;
  built.set(owner, building);
  try {
    const permix = await buildPermix(owner, built);
    built.set(owner, permix);
    return permix;
  } catch (error) {
    built.delete(owner);
    throw error;
  }
};

const withBuiltOwners = async <T>(built: BuiltOwners, fn: () => Promise<T>): Promise<T> => {
  if (activeBuilds.has(built)) {
    throw new Error(
      'BuiltOwners map cannot be shared across concurrent installPermissions/permixOf calls: build owners sequentially within a batch',
    );
  }
  activeBuilds.add(built);
  try {
    return await fn();
  } finally {
    activeBuilds.delete(built);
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
): Promise<void> => withBuiltOwners(built, () => installEntries(permix, permissions, built));

export const permixOf = async <Action extends string = string>(
  permissions: Permissions<Action>,
  built: BuiltOwners = new Map(),
): Promise<Permix<Action>> => withBuiltOwners(built, () => buildPermix(permissions, built));
