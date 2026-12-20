import { engineGlobals } from '@inixiative/globals';

export const withExactStrings = <T>(fn: () => T): T =>
  engineGlobals.with(
    { 'jsonRules.string.caseInsensitive': false, 'jsonRules.string.fuzzy': false },
    fn,
  );
