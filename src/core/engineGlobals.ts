import type { EngineGlobalDefaults } from '@inixiative/globals';

declare module '@inixiative/globals' {
  interface EngineGlobalValues {
    /** The field a record's grants are keyed by: `id` unless the app sets another (`uuid`, `_id`). */
    'permissions.idField': string;
  }
}

/**
 * The engine settings this package registers, by name. Exported so the d.ts bundle keeps the
 * declaration above: a consumer's `engineGlobals.set('permissions.idField', 'uuid')` typechecks
 * without redeclaring it.
 */
export type PermissionsEngineGlobals = EngineGlobalDefaults<'permissions'>;
