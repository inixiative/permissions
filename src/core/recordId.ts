import { engineGlobals, registerEngineGlobals } from '@inixiative/json-rules';
import type { Row } from './types';

registerEngineGlobals('permissions', { idField: 'id' });

/** The engine's id field, `permissions.idField` in `engineGlobals`. */
export const idField = (): string => engineGlobals.get('permissions.idField');

/** The row's string id as permix keys grants, or undefined when absent or not a non-empty string. */
export const recordId = (record: Row, field = idField()): string | undefined => {
  const value = record[field];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

/** Whether a column holds nothing a key can use: null, undefined or the empty string. */
export const hasNoValue = (value: unknown): boolean => value == null || value === '';
