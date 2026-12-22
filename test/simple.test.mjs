import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Keypair } from '@solana/web3.js';
import { main, parseArgs, claimWallet } from '../cli/solsaver.mjs';
import { findJob, friendly } from '../cli/scan.mjs';

const wallet = '11111111111111111111111111111111',
  code = 'a'.repeat(48);

test('everyday words for help and version work', async (t) => {
  const lines = [];
  t.mock.method(console, 'log', (s) => lines.push(String(s)));
  for (const a of [[], ['-h'], ['--help'], ['help'], ['claim', '--help']])
    assert.equal(await main(a), 0);
  assert.match(lines[0], /claim --keypair <file>/);
  for (const a of [['--version'], ['-v'], ['version']])
    assert.equal(await main(a), 0);
  assert.match(lines.at(-1), /^\d+\.\d+\.\d+$/);
  await assert.rejects(main([wallet]), /Did you mean: scan 1111/);
});

test('the obvious argument may be given without its flag', () => {
  assert.equal(parseArgs(['scan', wallet]).options.wallet, wallet);
  assert.equal(parseArgs(['claim', code]).options.job, code);
  assert.equal(parseArgs(['status', code, '--json']).options.job, code);
  assert.throws(
    () => parseArgs(['scan', 'notanaddress']),
    /not a valid Solana address/,
  );
  assert.throws(() => parseArgs(['claim', wallet]), /Unknown argument/);
});

test('claim without a code finds the job for the keypair wallet and never relaxes the fee cap', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'simple-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const key = Keypair.generate(),
    file = join(dir, 'id.json');
  await writeFile(file, JSON.stringify([...key.secretKey]));
  let asked;
  const sdk = {
    scan: async (address) => ({
      complete: true,
      bulkInventory: { accounts: 3, grossLamports: 6117840n },
      prepareBulk: async (limits) => {
        asked = { address, ...limits };
        return { exportClaimCode: () => code };
      },
    }),
  };
  let ran;
  const run = async (options) => ((ran = options), { complete: true });
  await claimWallet(
    { keypair: file, 'max-fee-percent': '50' },
    { log() {}, ask: async () => '', sdk, run },
  );
  assert.equal(asked.address, key.publicKey.toBase58());
  assert.equal(asked.maxFeeBps, 1000);
  assert.equal(ran.job, code);
  assert.equal(ran.signer.address, key.publicKey.toBase58());
  await claimWallet(
    { keypair: file, 'max-fee-percent': '5' },
    { log() {}, ask: async () => '', sdk, run },
  );
  assert.equal(asked.maxFeeBps, 500);
  await assert.rejects(
    claimWallet({}, { log() {}, ask: async () => '', sdk, run }),
    /keypair/,
  );
  await assert.rejects(
    claimWallet(
      { keypair: file, cluster: 'devnet' },
      { log() {}, ask: async () => '', sdk, run },
    ),
    /--job/,
  );
});

test('nothing to claim and incomplete checks never start a job', async () => {
  const empty = {
    scan: async () => ({
      complete: true,
      bulkInventory: { accounts: 0, grossLamports: 0n },
      prepareBulk: async () => assert.fail('no job'),
    }),
  };
  const opts = { maxFeeBps: 1000, log() {}, sol: String };
  assert.equal(await findJob(wallet, { ...opts, sdk: empty }), null);
  const partial = {
    scan: async () => ({ ...(await empty.scan()), complete: false }),
  };
  await assert.rejects(
    findJob(wallet, { ...opts, sdk: partial }),
    /incomplete/,
  );
});

test('SDK error codes become plain advice', () => {
  const e = Object.assign(Error('BULK_PAUSED'), {
    name: 'SolsaverError',
    code: 'BULK_PAUSED',
  });
  assert.match(friendly(e).message, /paused.*again later/);
  const other = Error('x');
  assert.equal(friendly(other), other);
});
