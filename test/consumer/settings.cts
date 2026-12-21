import { engineGlobals } from '@inixiative/globals';
import { makeRebacCheck } from '@inixiative/permissions';

engineGlobals.set('permissions.idField', 'uuid');
engineGlobals.set('jsonRules.string.fuzzy', false);
makeRebacCheck satisfies unknown;
