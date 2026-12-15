import type { Condition } from '@inixiative/json-rules';
import type { LensesAtRow } from '../lens';
import { dottedPath } from '../permissionsAnnotation';
import type { ActionState } from '../permix';
import type { ResolvedSchemaMap } from '../schemaMap';
import type { AdditionalRules, PermixLike } from '../types';

/** Exact for the current snapshot of fully hydrated records of the declared schema map. */
export type AdmittedRecordsReflection =
  | { kind: 'exact'; condition: Condition }
  | { kind: 'requiresCheck'; path: string; reason: string };

export class RequiresCheck extends Error {
  constructor(
    readonly path: string,
    reason: string,
  ) {
    super(reason);
  }
}

export const refuse = (path: string, reason: string): never => {
  throw new RequiresCheck(path, reason);
};

export const exactStringOptions = { caseInsensitive: false, fuzzy: false } as const;

export const isSingleSegmentName = (name: string) =>
  dottedPath.test(name) && !name.includes('.') && !(name in Object.prototype);

export type ReflectionPosition = {
  at: Pick<LensesAtRow, 'resource' | 'under'>;
  permix: PermixLike;
  path: string;
  depth: number;
};

export type ReflectionContext = {
  schemaMap: ResolvedSchemaMap;
  idFieldName: string;
  additionalRules: AdditionalRules | undefined;
  activeActionKeys: Set<string>;
  grantIdsByTable: Map<Record<string, ActionState>, Map<string, string[]>>;
  remainingBudget: number;
};

export const textCost = (text: string) => 1 + Math.floor(text.length / 64);

export const consumeBudget = (
  context: ReflectionContext,
  { path, depth }: ReflectionPosition,
  cost = 1,
) => {
  context.remainingBudget -= cost;
  if (depth > 64 || context.remainingBudget < 0) refuse(path, 'reflection limit exceeded');
};
