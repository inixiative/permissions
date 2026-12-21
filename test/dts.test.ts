import { expect, test } from 'bun:test';
import { join } from 'node:path';

const run = (...command: string[]) => {
  const { exitCode, stdout } = Bun.spawnSync(['bunx', ...command], {
    cwd: join(import.meta.dir, '..'),
  });
  return { exitCode, stdout: stdout.toString() };
};

test('ESM and CommonJS consumers of the built package typecheck its settings', () => {
  expect(run('tsup').exitCode).toBe(0);
  expect(run('tsc', '--noEmit', '-p', 'test/consumer')).toEqual({ exitCode: 0, stdout: '' });
}, 120_000);
