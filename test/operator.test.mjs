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
