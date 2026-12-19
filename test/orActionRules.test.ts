import { describe, expect, test } from 'bun:test';
import { orActionRules, ruleFieldEqualsValue } from '../index';

describe('orActionRules', () => {
  test('drops empty/deny arms and unwraps a single surviving arm', () => {
    expect(orActionRules([])).toBeNull();
    expect(orActionRules([undefined, null, false])).toBeNull();
    expect(orActionRules([undefined, 'read', false])).toBe('read');
  });

  test('absorbs true and flattens nested plain any groups', () => {
    expect(orActionRules(['read', true, 'operate'])).toBe(true);
    expect(orActionRules([{ any: ['read', { any: ['operate', null] }] }, 'manage'])).toEqual({
      any: ['read', 'operate', 'manage'],
    });
    expect(orActionRules([{ any: ['read', true] }, 'operate'])).toBe(true);
  });
});

describe('ruleFieldEqualsValue', () => {
  test('builds a positive literal equality ActionRule without exists', () => {
    expect(ruleFieldEqualsValue('organization.id', 'o1')).toEqual({
      rule: { field: 'organization.id', operator: 'equals', value: 'o1' },
    });
    expect(ruleFieldEqualsValue('count', 3)).toEqual({
      rule: { field: 'count', operator: 'equals', value: 3 },
    });
    expect(ruleFieldEqualsValue('isPublic', true)).toEqual({
      rule: { field: 'isPublic', operator: 'equals', value: true },
    });
  });
});
