import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {DIRECT_KINDS, ROUTINE_KINDS} from 'solsaver-sdk/direct';
import {claimFinds, findLine, findsOf} from '../cli/direct.mjs';
import {DEPOSIT_APPS} from '../cli/deposits.mjs';
import {autoClaim, claimWallet, exitCode, parseArgs} from '../cli/solsaver.mjs';
import {reportOthers} from '../cli/scan.mjs';
import {VerifyError} from '../cli/verify.mjs';

const user = Keypair.generate(),
  wallet = user.publicKey.toBase58(),
  service = Keypair.generate().publicKey.toBase58(),
  key = () => Keypair.generate().publicKey.toBase58();
const authority = generateKeyPairSync('ed25519'),
  authorityKey = bs58.encode(authority.publicKey.export({format: 'der', type: 'spki'}).subarray(-32));
const authorization = (maxFeeBps = 2000) => {
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      purpose: 'solsaver-bulk-recipient',
      cluster: 'mainnet',
      serviceWallet: service,
      notBefore: 0,
      expiresAt: Date.now() + 60_000,
      maxFeeBps
    })
  );
  return Buffer.from(
    JSON.stringify({
      payload: payload.toString('base64'),
      signature: sign(null, payload, authority.privateKey).toString('base64')
    })
  );
};
const sol = (/** @type {bigint} */ n) => Number(n) / 1e9 + ' SOL';
const claim = (kind, lamports = 40_000_000n) => ({kind, account: key(), lamports});

/** Runs the step with a stand-in for the SDK, which settles everything it is asked for. */
async function step(claims, io = {}, {fail, state = 'settled', maxFeeBps = 2000} = {}) {
  const lines = [],
    asked = [],
    calls = [];
  const rows = await claimFinds({claims}, {address: wallet}, {
    log: (l) => lines.push(l),
    ask: async (q) => {
      asked.push(q);
      return io.answer ?? 'CLAIM';
    },
    sol,
    rpcUrl: 'https://rpc.example.com/',
    maxFeeBps: 2000,
    authorityKeys: {mainnet: authorityKey},
    authorizationBytes: authorization(maxFeeBps),
    direct: {
      DIRECT_KINDS,
      SECURITY_CODES: ['MESSAGE_CHANGED'],
      claimDirect: async (o) => {
        calls.push(o);
        for (const c of claims.filter((c) => o.kinds.includes(c.kind))) {
          if (fail && calls.length > 1) throw Error(fail);
          await o.onStep({...c, state, netLamports: 1, signature: 'sig', reason: 'x'});
        }
      }
    },
    ...io
  });
  return {rows, lines: lines.join('\n'), asked, calls};
}

test('the client knows every kind of the SDK that has no step of its own', () => {
  const own = ['stake-withdraw', 'buffer-close', ...DEPOSIT_APPS.map((app) => app.kind)];
  const kinds = Object.keys(DIRECT_KINDS).filter((k) => !own.includes(k));
  assert.equal(findsOf({claims: kinds.map((k) => claim(k))}).length, kinds.length);
});

test('routine finds are shown with amount and fee and claimed after one question', async () => {
  const claims = [claim('pump-creator'), claim('stake-excess', 1_000_000_000n), claim('lut-close')];
  const {rows, lines, asked, calls} = await step(claims);
  assert.equal(rows.length, 3);
  assert.equal(asked.length, 1);
  assert.deepEqual(calls[0].kinds, ['pump-creator', 'stake-excess', 'lut-close']);
  assert.equal(calls[0].serviceWallet, service);
  assert.equal(calls[0].maxFeeBps, 2000);
  assert.match(lines, /Pump\.fun creator fees .* 0\.04 SOL · fee 20% · about 0\.032 SOL to you/);
  assert.match(lines, /Extra SOL on active stake .* 1 SOL · fee 3% · about 0\.97 SOL to you/);
  assert.match(lines, /Together about 1\.034 SOL/);
});

test('a find that ends something has its own question, and --yes never answers it', async () => {
  const claims = [claim('nonce'), claim('lut-close'), claim('wsol-unwrap')];
  const manual = await step(claims);
  assert.equal(manual.asked.length, 3);
  assert.deepEqual(manual.calls.map((c) => c.kinds), [['wsol-unwrap'], ['lut-close'], ['nonce']]);
  assert.match(manual.lines, /Transactions signed earlier with its nonce stop working/);
  const auto = await step(claims, {yes: true, finds: true});
  assert.equal(auto.asked.length, 0);
  assert.deepEqual(auto.calls.map((c) => c.kinds), [['lut-close']]);
  assert.match(auto.lines, /--yes never answers this one/);
  for (const kind of auto.calls[0].kinds) assert.ok(ROUTINE_KINDS.includes(kind));
});

test('nothing is claimed without a yes, without --finds or above the cap', async () => {
  const claims = [claim('pump-creator'), claim('stake-excess')];
  assert.equal((await step(claims, {answer: ''})).calls.length, 0);
  const left = await step(claims, {yes: true});
  assert.equal(left.calls.length, 0);
  assert.match(left.lines, /Add --finds to claim them too/);
  const capped = await step(claims, {maxFeeBps: 1000});
  assert.deepEqual(capped.calls[0].kinds, ['stake-excess']);
  assert.match(capped.lines, /above your --max-fee-percent, left as it is/);
  const authorized = await step(claims, {}, {maxFeeBps: 1000});
  assert.deepEqual(authorized.calls[0].kinds, ['stake-excess']);
  assert.match(authorized.lines, /may not sign at that rate yet/);
});

test('a refused check stops the step and keeps what was already claimed', async () => {
  await assert.rejects(
    step([claim('wsol-unwrap'), claim('pump-creator')], {}, {fail: 'MESSAGE_CHANGED'}),
    (e) => e instanceof VerifyError && /not signed/.test(e.message) && e.rows.length === 1
  );
  const open = await step([claim('wsol-unwrap'), claim('pump-creator')], {}, {state: 'pending'});
  assert.equal(open.calls.length, 1, 'an open transaction is settled first');
});

test('each outcome says what happened and what to do', () => {
  const line = (change) => findLine({...claim('pump-creator'), ...change}, sol);
  assert.match(line({state: 'settled', netLamports: 32_000_000, signature: 's'}), /\+0\.032 SOL · s$/);
  assert.match(line({state: 'pending', signature: 's'}), /outcome pending/);
  assert.match(line({state: 'skipped', reason: 'REVIEW_ON_SITE'}), /solsaver\.site/);
  assert.match(line({state: 'skipped', reason: 'AMOUNT_CHANGED'}), /Nothing was signed/);
  assert.match(
    line({state: 'skipped', reason: 'Unwrap and close your existing WSOL account first.'}),
    /not claimed: Unwrap and close your existing WSOL account first\. Nothing was signed\.$/
  );
});

test('--finds needs --yes, and a timer of at least 6 hours', () => {
  const parse = (...args) => parseArgs(['claim', '--keypair', 'f', ...args]).options;
  assert.equal(parse('--yes', '--finds').finds, true);
  assert.equal(parse('--yes', '--finds', '--every', '6h').finds, true);
  assert.equal(parse('--yes', '--finds', '--every', '1d').finds, true);
  assert.throws(() => parse('--finds'), /--yes/);
  assert.throws(() => parse('--yes', '--finds', '--every', '1h'), /6h or longer/);
  assert.throws(() => parse('--yes', '--finds', '--job', 'a'.repeat(48)), /leave out --job/);
});

test('the exit code tells a script about open, refused and left finds', () => {
  const code = (extra) => exitCode({complete: true, ...extra});
  assert.equal(code({finds: [{state: 'settled'}]}), 0);
  assert.equal(code({finds: [{state: 'pending'}]}), 3);
  assert.equal(code({finds: [{state: 'skipped'}]}), 2);
  assert.equal(code({findError: 'x', refused: true}), 4);
  assert.equal(code({findError: 'x', nothingToClaim: true}), 2);
});

test('claim --keypair offers the finds after the full check, and a refused one stops the rest', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'finds-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'id.json'),
    auth = join(dir, 'auth.json');
  await writeFile(file, JSON.stringify([...user.secretKey]));
  await writeFile(auth, authorization());
  const find = claim('pump-creator'),
    row = {name: 'pump-creator-fees', status: 'complete', route: 'owner-review', findings: 1};
  let scans = 0;
  const sdk = {
    scan: async () => ({complete: true, bulkInventory: {accounts: 0}, stakeLamports: 0n, claims: []}),
    scanFull: async () => {
      scans++;
      return {
        routes: {complete: true, modules: [row], historyRows: 0, nonceRows: 0},
        modules: [{name: row.name, findings: [{account: find.account}]}],
        history: {nonces: []},
        claims: [find, {kind: 'buffer-close', account: key(), lamports: 1n}],
        createReviewLink: async () => ({url: 'private'})
      };
    }
  };
  const lines = [];
  // The built-in key did not sign this test authorization, so the step refuses.
  const refused = await claimWallet(
    {keypair: file, 'recipient-authorization': auth},
    {log: (l) => lines.push(l), ask: async () => 'CLAIM', sdk}
  );
  assert.match(refused.findError, /signature is invalid/);
  assert.equal(exitCode(refused), 4);
  assert.equal(refused.buffers, undefined);
  assert.match(lines.join('\n'), /Pump\.fun creator fees/);
  assert.doesNotMatch(lines.join('\n'), /pump-creator-fees|Leftover program-deploy/);
  assert.equal(scans, 1);
  // A dry run signs nothing, not even the proof for the full check.
  await claimWallet({keypair: file, 'dry-run': true}, {log() {}, ask: async () => '', sdk});
  assert.equal(scans, 1);
});

test('a timer stops on a refused find', async () => {
  await assert.rejects(
    autoClaim(
      {keypair: 'f', yes: true, finds: true, every: '6h'},
      {log() {}, ask: async () => '', run: async () => ({refused: true, findError: 'refused here'}), sleep: async () => {}, rounds: 2}
    ),
    (e) => e instanceof VerifyError && /refused here/.test(e.message)
  );
});

test('a source that did not finish does not hold back the finds of the others', async () => {
  const keep = {},
    lines = [];
  const result = {
    routes: {
      complete: false,
      modules: [{name: 'kamino-obligations', status: 'incomplete', route: 'hold', findings: 0}],
      historyRows: 0,
      nonceRows: 0
    },
    modules: [],
    claims: [claim('pump-creator')]
  };
  const out = await reportOthers(wallet, {}, {log: (l) => lines.push(l), keep, sdk: {scanFull: async () => result}});
  assert.equal(out.complete, false);
  assert.equal(keep.finds, result);
  assert.equal(keep.report, undefined);
});
