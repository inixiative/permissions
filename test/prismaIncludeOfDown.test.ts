import { describe, expect, test } from 'bun:test';
import { prismaIncludeOfDown } from '../index';

describe('prismaIncludeOfDown: the `down` that `loadMany` is given, as a Prisma include', () => {
  test('a declared path nests an include, and a leaf is true', () => {
    expect(
      prismaIncludeOfDown({
        participants: { chatMember: { shopper: { user: {} }, staffUser: {} } },
      }),
    ).toEqual({
      participants: {
        include: {
          chatMember: { include: { shopper: { include: { user: true } }, staffUser: true } },
        },
      },
    });
  });

  test('a list with nothing declared under its items is true, and each list is its own key', () => {
    expect(prismaIncludeOfDown({ kids: {}, tags: {} })).toEqual({
      kids: true,
      tags: true,
    });
  });

  test('a resource that declares no list has no include', () => {
    expect(prismaIncludeOfDown({})).toBeUndefined();
  });
});
