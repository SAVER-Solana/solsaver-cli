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

test('automatic claims need --yes, keep running past ordinary errors and stop on a failed check', async () => {
  const { autoClaim, intervalMs, lamportsFromSol } =
    await import('../cli/solsaver.mjs');
  const { VerifyError } = await import('../cli/verify.mjs');
  assert.equal(intervalMs('6h'), 21600000);
  for (const bad of ['5m', '31d', '6', 'h', '1.5h'])
    assert.throws(() => intervalMs(bad));
  assert.equal(lamportsFromSol('0.01'), 10000000n);
  assert.throws(() => lamportsFromSol('0.0000000001'));
  const io = { log() {}, ask: async () => '', sleep: async () => {} };
  await assert.rejects(
    autoClaim({ keypair: 'k', every: '6h' }, { ...io, rounds: 1 }),
    /--yes/,
  );
  await assert.rejects(
    autoClaim({ keypair: 'k', every: '6h', yes: true, job: code }, io),
    /--job/,
  );
  const seen = [];
  let n = 0;
  const run = async (options) => {
    seen.push(options);
    if (++n === 1) throw Error('network');
    return { nothingToClaim: true };
  };
  assert.equal(
    await autoClaim(
      { keypair: 'k', every: '1h', yes: true },
      { ...io, run, rounds: 3 },
    ),
    0,
  );
  assert.equal(seen.length, 3);
  assert(seen.every((o) => !('every' in o) && o.yes));
  const refuse = async () => {
    throw new VerifyError('changed');
  };
  await assert.rejects(
    autoClaim(
      { keypair: 'k', every: '1h', yes: true },
      { ...io, run: refuse, rounds: 3 },
    ),
    VerifyError,
  );
  assert.throws(() => parseArgs(['scan', wallet, '--every', '1h']));
});

test('a minimum net skips a small round instead of failing', async () => {
  const sdk = {
    scan: async () => ({
      complete: true,
      bulkInventory: { accounts: 2, grossLamports: 4000000n },
      prepareBulk: async ({ minEstimatedNetLamports }) => {
        assert.equal(minEstimatedNetLamports, 10000000n);
        throw Object.assign(Error('x'), {
          name: 'SolsaverError',
          code: 'BELOW_MINIMUM',
        });
      },
    }),
  };
  assert.equal(
    await findJob(wallet, {
      maxFeeBps: 1000,
      minNetLamports: 10000000n,
      log() {},
      sol: String,
      sdk,
    }),
    null,
  );
});

test('long claim intervals never overflow a Node timer or start an extra round', async () => {
  const {autoClaim, intervalMs} = await import('../cli/solsaver.mjs');
  for (const every of ['10m', '24d', '25d', '720h', '30d']) {
    const events = [];
    await autoClaim({every, yes: true}, {
      rounds: 2, log() {}, ask: async () => '',
      run: async () => {events.push('claim'); return {nothingToClaim: true};},
      sleep: async ms => {assert(ms > 0 && ms <= 2_147_483_647); events.push(ms);}
    });
    assert.equal(events.shift(), 'claim');
    assert.equal(events.pop(), 'claim');
    assert.equal(events.reduce((sum, ms) => sum + ms, 0), intervalMs(every));
  }
});
