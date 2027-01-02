import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { join, posix } from 'node:path';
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
  assert.equal(rows.length, 44);
  // SDK 0.22.0 added LaunchLab SOL and Meteora DBC creator payouts as single-use grants.
  assert.equal(rows.filter((r) => r.mode === 'manual-or-inventory').length, 23);
  assert.equal(rows.filter((r) => r.mode === 'bulk').length, 2);
  const modes = new Map(rows.map((r) => [r.name, r.mode]));
  // Save deposits are withdrawn by the claim command after its own question, not by a grant.
  for (const name of ['save-solend', 'program-data', 'kamino-obligations', 'nft-index-das'])
    assert.equal(modes.get(name), 'manual-or-inventory');
  for (const name of ['openbook-v1', 'serum-v3'])
    assert.equal(modes.get(name), 'openorders-close');
  assert.equal(modes.get('raydium-launchlab'), 'launch-sol');
  assert.equal(modes.get('meteora-dbc-creator'), 'dbc-creator');
  // SDK 0.24.0: Mango Markets account closes and Marinade ticket claims.
  assert.equal(modes.get('mango-v4-accounts'), 'mango-close');
  assert.equal(modes.get('marinade-tickets'), 'marinade-claim');
  for (const kind of ['pump-creator', 'raydium-creator', 'marginfi-close', 'kamino-farm-close',
    'jupiter-dca-close', 'pump-volume-close', 'jito-claim-close'])
    assert.ok(rows.some((r) => r.mode === kind));
  assert.equal(run('execute').status, 1);
});

test('source companion pins every runtime module in the bundled SDK', () => {
  const root = join('node_modules', 'solsaver-sdk');
  const source = readFileSync('cli/operator.mjs', 'utf8');
  const pins = new Map([...source.matchAll(/'([^']+)': '([a-f0-9]{64})'/g)].map(([, file, hash]) => [file, hash]));
  const files = new Set(['package.json', 'operator/cli.mjs']);
  for (const file of files) {
    const bytes = readFileSync(join(root, file));
    assert.equal(pins.get(file), createHash('sha256').update(bytes).digest('hex'), file);
    for (const [, relative] of bytes.toString().matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
      files.add(posix.join(posix.dirname(file), relative));
    }
  }
  assert.ok(files.has('operator/verify.mjs') && files.has('operator/creator.mjs'));
});

test('source companion includes all direct withdrawal modules in the SDK review', () => {
  const root = join('node_modules', 'solsaver-sdk');
  const source = readFileSync('cli/operator.mjs', 'utf8');
  const files = new Set(['operator/direct.mjs']);
  for (const file of files) {
    assert.ok(source.includes(`'${file}': '`), file);
    const code = readFileSync(join(root, file), 'utf8');
    for (const [, relative] of code.matchAll(/(?:from\s+|import\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g)) {
      files.add(posix.join(posix.dirname(file), relative));
    }
  }
  assert.ok(files.has('operator/kamino.mjs') && files.has('operator/save.mjs'));
});
