import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseArgs, feeCapBps, main} from '../cli/solsaver.mjs';
test('operator flags must be unambiguous and never consume a safety switch', () => {
  for (const args of [
    ['--rpc', '--dry-run'],
    ['--max-fee-percent', '--yes'],
    ['--dryrun', 'yes'],
    ['--yes', '--dry-run'],
    ['--rpc', 'a', '--rpc', 'b'],
    ['--parallel', '0'],
    ['--job', '']
  ])
    assert.throws(() => parseArgs(['claim', ...args]));
  assert.equal(parseArgs(['claim', '--rpc', 'https://example.org', '--dry-run']).options['dry-run'], true);
});
test('caps use exact basis points, never upward rounding', () => {
  for (let i = 0; i <= 10000; i++) assert.equal(feeCapBps(i / 100), i);
  for (const x of ['0.009', '4.999', '1e1', '-1', '100.01', '', NaN]) assert.throws(() => feeCapBps(x));
});
test('invalid commands and missing status codes cannot signal successful work', async () => {
  await assert.rejects(main(['cliam']), /Unknown command/);
  await assert.rejects(main(['status']), /job/);
});
