import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
test('operator refuses an unpinned source tree before import', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'operator-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'package.json'), '{}');
  const result = spawnSync(process.execPath, ['cli/operator.mjs', 'coverage'], {
    env: { ...process.env, SOLSAVER_SDK_ROOT: root },
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Operator source changed/);
});
test('operator reports bounded coverage offline and refuses missing permissions', () => {
  const run = (...args) =>
    spawnSync(process.execPath, ['cli/solsaver.mjs', 'operator', ...args], {
      encoding: 'utf8',
      env: {},
    });
  const output = run('coverage');
  assert.equal(output.status, 0, output.stderr);
  const rows = JSON.parse(output.stdout);
  assert.equal(rows.length, 40);
  assert.equal(rows.filter((r) => r.mode === 'manual-or-inventory').length, 31);
  assert.equal(rows.filter((r) => r.mode === 'bulk').length, 2);
  for (const kind of ['pump-creator', 'raydium-creator'])
    assert.ok(rows.some((r) => r.mode === kind));
  assert.equal(run('execute').status, 1);
});
