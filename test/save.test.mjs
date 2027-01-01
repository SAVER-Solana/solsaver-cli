import {test} from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import bs58 from 'bs58';
import {Keypair} from '@solana/web3.js';
import {directPolicy} from '../cli/direct.mjs';
import {DEPOSIT_APPS, claimDeposits, depositLine, tokenAmount} from '../cli/deposits.mjs';
import {claimWallet, exitCode, parseArgs} from '../cli/solsaver.mjs';
import {reportOthers} from '../cli/scan.mjs';
import {VerifyError} from '../cli/verify.mjs';

const [SAVE, KAMINO, TRADES] = DEPOSIT_APPS;
const user = Keypair.generate(),
  wallet = user.publicKey.toBase58(),
  service = Keypair.generate().publicKey.toBase58(),
  account = Keypair.generate().publicKey.toBase58(),
  reserve = Keypair.generate().publicKey.toBase58(),
  USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
  SOL = 'So11111111111111111111111111111111111111112',
  RPC = 'https://rpc.example.com/';
const deposit = (extra = {}) => ({
  kind: 'save-withdraw',
  account,
  reserve,
  receipt: false,
  mint: USDC,
  decimals: 6,
  estimatedRaw: 2_513_482_917n,
  limited: false,
  ...extra
});
const authority = generateKeyPairSync('ed25519'),
  authorityKey = bs58.encode(authority.publicKey.export({format: 'der', type: 'spki'}).subarray(-32));
function authorization(change = {}, key = authority.privateKey) {
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      purpose: 'solsaver-bulk-recipient',
      cluster: 'mainnet',
      serviceWallet: service,
      notBefore: 0,
      expiresAt: Date.now() + 60_000,
      maxFeeBps: 1000,
      ...change
    })
  );
  return Buffer.from(
    JSON.stringify({
      payload: payload.toString('base64'),
      signature: sign(null, payload, key).toString('base64')
    })
  );
}
const settled = {
  kind: 'save-withdraw',
  account,
  reserve,
  state: 'settled',
  signature: 'S'.repeat(88),
  mint: USDC,
  decimals: 6,
  netRaw: '2438078429',
  serviceRaw: '75404487',
  depositLamports: 754475,
  partial: false
};
/** Runs the step with a stand-in for the SDK that records what it was asked to do. */
async function step(options = {}, {deposits = [deposit()], answer = 'CLAIM', rows = [settled], fail} = {}) {
  const lines = [],
    questions = [],
    calls = [];
  const direct = {
    DIRECT_KINDS: {'save-withdraw': 300},
    SECURITY_CODES: ['MESSAGE_CHANGED'],
    claimDirect: async (o) => {
      calls.push(o);
      if (fail) throw fail;
      rows.forEach(o.onStep);
      return rows;
    }
  };
  const result = await claimDeposits(
    SAVE,
    {wallet, saveDeposits: deposits},
    {address: wallet},
    {
      log: (l) => lines.push(l),
      ask: async (q) => (questions.push(q), answer),
      rpcUrl: RPC,
      maxFeeBps: 1000,
      direct,
      authorityKeys: {mainnet: authorityKey},
      authorizationBytes: authorization(),
      ...options
    }
  );
  return {result, lines: lines.join('\n'), questions, calls};
}

test('a Save deposit is shown with fee and net, and withdrawn after CLAIM', async () => {
  const {result, lines, questions, calls} = await step({}, {deposits: [deposit(), deposit({mint: SOL, decimals: 9})]});
  assert.deepEqual(result, [settled]);
  assert.match(lines, /2513\.482917 USDC · service fee 75\.404487 USDC · you receive about 2438\.07843 USDC/);
  assert.match(lines, /1 March 2027/);
  assert.match(lines, /WSOL/);
  assert.match(lines, /\+2438\.078429 USDC · 0\.000754475 SOL paid for new token accounts · SSS/);
  assert.equal(questions.length, 1);
  assert.deepEqual(calls[0].kinds, ['save-withdraw']);
  assert.equal(calls[0].serviceWallet, service, 'the recipient comes from the signed authorization');
  assert.equal(calls[0].maxFeeBps, 1000);
});
test('nothing is signed without a clear yes, above the fee cap or in a dry run', async () => {
  for (const [options, io] of [
    [{}, {answer: ''}],
    [{}, {answer: 'claim'}],
    [{yes: true}, {}],
    [{dryRun: true}, {}],
    [{maxFeeBps: 299}, {}],
    [{}, {deposits: []}]
  ]) {
    const {result, calls} = await step(options, io);
    assert.deepEqual([result, calls.length], [[], 0]);
  }
  const {questions, calls} = await step({yes: true, allowed: true});
  assert.deepEqual([questions.length, calls.length], [0, 1]);
});
test('the recipient must be signed by the built-in key, unexpired and equal to a pinned wallet', async () => {
  const wrong = generateKeyPairSync('ed25519').privateKey;
  for (const options of [
    {authorizationBytes: authorization({}, wrong)},
    {authorizationBytes: authorization({expiresAt: 1})},
    {pinnedServiceWallet: wallet},
    {authorizationBytes: undefined, fetcher: async () => new Response('{}')}
  ])
    await assert.rejects(step(options), VerifyError);
  const {calls} = await step({authorizationBytes: authorization({maxFeeBps: 250})});
  assert.equal(calls[0].maxFeeBps, 250, 'a lower signed rate wins');
});
test('a refused check stops with its own error; a settled mismatch names the signature', async () => {
  await assert.rejects(step({}, {fail: Error('MESSAGE_CHANGED')}), (e) => {
    assert.ok(e instanceof VerifyError);
    assert.match(e.message, /Save withdrawal refused \(MESSAGE_CHANGED\).*not signed/);
    return true;
  });
  await assert.rejects(
    step({}, {fail: Object.assign(Error('RECEIPT_MISMATCH'), {signature: 'abc'})}),
    /Save withdrawal abc could not be reconciled/
  );
});
test('the key signs only what was simulated, and at most a small SOL cost', async () => {
  const policy = (change) => {
    const p = directPolicy({address: wallet, signTransactions: async () => [{[wallet]: new Uint8Array(64)}]}, RPC,
      async (_, init) => {
        const {method} = JSON.parse(init.body),
          rows = [{lamports: method === 'getMultipleAccounts' ? 10_000_000 : 10_000_000 + change}];
        return new Response(JSON.stringify({result: {value: method === 'getMultipleAccounts' ? rows : {err: null, accounts: rows}}}));
      }, -6_100_000n, undefined);
    return p;
  };
  // A legacy transaction with one empty signature and an empty message for this wallet.
  const message = Buffer.concat([
      Buffer.from([1, 0, 0, 1]),
      user.publicKey.toBuffer(),
      Buffer.alloc(32),
      Buffer.from([0])
    ]),
    wire = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), message]).toString('base64');
  const run = async (change, bytes = message) => {
    const p = policy(change),
      call = (method, params) => p.fetcher(RPC, {body: JSON.stringify({method, params})});
    await call('getMultipleAccounts', [[wallet], {}]);
    await call('simulateTransaction', [wire, {accounts: {addresses: [wallet]}}]);
    return p.signer.signTransactions([{messageBytes: bytes}]);
  };
  await run(-1_513_950);
  await assert.rejects(run(-6_100_001), /BELOW_MINIMUM/);
  await assert.rejects(run(-5000, Buffer.concat([message, Buffer.from([1])])), /SIMULATION_MISMATCH/);
});
test('every outcome says what happened and what to do', () => {
  const line = (change) => depositLine({...settled, ...change}, (n) => n + ' lamports');
  assert.match(line({partial: true}), /rest is lent out and stays in Save/);
  assert.match(line({state: 'pending'}), /signed, outcome pending/);
  assert.match(line({state: 'failed', reason: 'x'}), /not confirmed \(x\)/);
  assert.match(line({state: 'skipped', reason: 'SAVE_UNAVAILABLE'}), /cannot pay it out right now\. Nothing was signed/);
  assert.match(line({state: 'skipped', reason: 'ACCOUNT_CHANGED'}), /Nothing was signed/);
  assert.equal(tokenAmount(5n, 0, SOL), '5 SOL');
  assert.equal(tokenAmount(1_000_000_001n, 9, SOL), '1.000000001 SOL');
  assert.match(tokenAmount(1n, 6, account), /^0\.000001 token /);
});
test('--save needs --yes and one manual run', () => {
  assert.equal(parseArgs(['claim', '--keypair', 'f', '--yes', '--save']).options.save, true);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--save']), /--yes/);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--yes', '--save', '--every', '6h']), /leave out/);
  assert.throws(() => parseArgs(['scan', wallet, '--save']), /Unknown argument/);
});
test('the exit code tells a script about open, refused and left deposits', () => {
  const code = (extra) => exitCode({complete: true, ...extra});
  assert.equal(code({save: [settled]}), 0);
  assert.equal(code({save: [{state: 'pending'}]}), 3);
  assert.equal(code({save: [{state: 'skipped'}]}), 2);
  assert.equal(code({saveError: 'x', refused: true}), 4);
  assert.equal(code({saveError: 'x', nothingToClaim: true}), 2);
});
test('claim --keypair offers the deposits after the full check, and not after a refused step', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'save-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const file = join(dir, 'id.json'),
    auth = join(dir, 'auth.json');
  await writeFile(file, JSON.stringify([...user.secretKey]));
  await writeFile(auth, authorization());
  const modules = [
      {name: 'save-solend', status: 'complete', route: 'owner-review', findings: 1},
      {name: 'program-buffers', status: 'complete', route: 'empty', findings: 0}
    ],
    full = {
      routes: {complete: true, modules, historyRows: 0, nonceRows: 0},
      claims: [],
      modules: [{name: 'save-solend', findings: [{account: deposit().account}]}],
      saveDeposits: [deposit()],
      createReviewLink: async () => ({url: 'private'})
    };
  const sdk = {
      scan: async () => ({
        complete: true,
        bulkInventory: {accounts: 0},
        stakeLamports: 0n,
        claims: []
      }),
      scanFull: async () => full
    },
    kinds = [];
  const direct = {
    DIRECT_KINDS: {'save-withdraw': 300},
    SECURITY_CODES: [],
    claimDirect: async (o) => {
      kinds.push(...o.kinds);
      return [settled];
    }
  };
  const lines = [];
  // The built-in key did not sign this test authorization, so the step refuses: nothing is claimed.
  const refused = await claimWallet(
    {keypair: file, 'recipient-authorization': auth},
    {log: (l) => lines.push(l), ask: async () => 'CLAIM', sdk, direct}
  );
  assert.equal(refused.refused, true);
  assert.match(refused.saveError, /signature is invalid/);
  assert.equal(exitCode(refused), 4);
  assert.deepEqual(kinds, []);
  assert.match(lines.join('\n'), /2513\.482917 USDC/);
  assert.doesNotMatch(lines.join('\n'), /save-solend|Nothing else found/, 'offered here, not listed for review');
});
test('a position with a loan stays on the review list', async () => {
  const lines = [];
  await reportOthers(
    wallet,
    {},
    {
      log: (l) => lines.push(l),
      sdk: {
        scanFull: async () => ({
          routes: {
            complete: true,
            modules: [{name: 'save-solend', status: 'complete', route: 'owner-review', findings: 2}],
            historyRows: 0,
            nonceRows: 0
          },
          claims: [],
          saveDeposits: [deposit()]
        })
      }
    }
  );
  assert.match(lines.join('\n'), /save-solend  2/);
});

test('reporting failure keeps the last signature and stops with a verification error', async () => {
  const fail = Object.assign(Error('STEP_REPORT_FAILED'), {rows: [{state: 'pending', signature: 'sig123'}]});
  await assert.rejects(step({}, {fail}), e => e instanceof VerifyError &&
    /reporting stopped.*pending sig123/.test(e.message) && !/not signed/.test(e.message));
});

const trade = (extra = {}) => ({
    kind: 'openorders-settle',
    account,
    source: 'serum-v3',
    openOrders: 0,
    lamports: 23_357_760n,
    assets: [
      {mint: USDC, decimals: 6, estimatedRaw: 100_000_000n},
      {mint: SOL, decimals: 9, estimatedRaw: 2_000_000_000n}
    ],
    ...extra
  }),
  collected = {
    kind: 'openorders-settle',
    account,
    state: 'settled',
    signature: 'T'.repeat(88),
    assets: [
      {mint: USDC, decimals: 6, netRaw: '90000000', serviceRaw: '10000000'},
      {mint: SOL, decimals: 9, netRaw: '1800000000', serviceRaw: '200000000'}
    ],
    depositLamports: 0
  },
  closed = {kind: 'openorders-close', account, state: 'settled', signature: 'U'.repeat(88), netLamports: '18680000'};
async function trades(options = {}, {deposits = [trade()], answer = 'CLAIM', rows = [collected, closed], fail} = {}) {
  const lines = [],
    questions = [],
    calls = [];
  const run = claimDeposits(
    TRADES,
    {wallet, deposits: [deposit(), ...deposits], saveDeposits: [deposit()]},
    {address: wallet},
    {
      log: (l) => lines.push(l),
      ask: async (q) => (questions.push(q), answer),
      rpcUrl: RPC,
      maxFeeBps: 2000,
      direct: {
        DIRECT_KINDS: {'openorders-settle': 1000, 'openorders-close': 2000},
        SECURITY_CODES: ['MESSAGE_CHANGED'],
        claimDirect: async (o) => {
          calls.push(o);
          rows.forEach(o.onStep);
          if (fail) throw fail;
        }
      },
      authorityKeys: {mainnet: authorityKey},
      authorizationBytes: authorization({maxFeeBps: 2000}),
      ...options
    }
  );
  return {result: await run.catch((e) => e), lines: lines.join('\n'), questions, calls};
}
test('tokens from old trades are collected and the empty account closed after one question', async () => {
  const {result, lines, questions, calls} = await trades();
  assert.deepEqual(result, [collected, closed]);
  assert.match(lines, /100 USDC \+ 2 SOL · service fee 10 USDC \+ 0\.2 SOL · you receive about 90 USDC \+ 1\.8 SOL/);
  assert.match(lines, /Each empty account is then closed: about 0\.02335776 SOL before a service fee of 20%/);
  assert.match(lines, /Old trades .* \+90 USDC \+ 1\.8 SOL · TTT/);
  assert.match(lines, /Empty Serum or OpenBook account .* \+0\.01868 SOL · UUU/);
  assert.equal(questions.length, 1);
  assert.deepEqual(calls[0].kinds, ['openorders-settle', 'openorders-close']);
  assert.deepEqual(calls[0].accounts, [account], 'no other empty account is closed by this answer');
});
test('the close is left out when it is not shown, and old trades need their own flag', async () => {
  const open = await trades({}, {deposits: [trade({openOrders: 2})]});
  assert.match(open.lines, /2 open orders are cancelled first/);
  assert.doesNotMatch(open.lines, /then closed/);
  assert.deepEqual(open.calls[0].kinds, ['openorders-settle']);
  assert.deepEqual((await trades({maxFeeBps: 1000})).calls[0].kinds, ['openorders-settle']);
  assert.deepEqual(
    (await trades({authorizationBytes: authorization({maxFeeBps: 1000})})).calls[0].kinds,
    ['openorders-settle'],
    'a lower signed rate wins'
  );
  assert.equal((await trades({yes: true})).calls.length, 0);
  assert.equal((await trades({yes: true, allowed: true})).calls.length, 1);
  assert.equal((await trades({maxFeeBps: 999})).calls.length, 0);
  assert.equal(parseArgs(['claim', '--keypair', 'f', '--yes', '--trades']).options.trades, true);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--trades']), /--yes/);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--yes', '--trades', '--every', '6h']), /leave out/);
});
test('a refused check keeps what was already collected, and the exit code follows', async () => {
  const {result} = await trades({}, {rows: [collected], fail: Error('MESSAGE_CHANGED')});
  assert.ok(result instanceof VerifyError);
  assert.deepEqual(result.rows, [collected]);
  const code = (extra) => exitCode({complete: true, ...extra});
  assert.equal(code({deposits: [collected]}), 0);
  assert.equal(code({deposits: [{state: 'pending'}]}), 3);
  assert.equal(code({depositError: 'x', refused: true}), 4);
  assert.match(
    depositLine({...collected, state: 'skipped', reason: 'DEPOSIT_UNAVAILABLE'}, String),
    /order book cannot pay it out right now\. Nothing was signed/
  );
});

const atKamino = (extra = {}) => ({
    kind: 'kamino-withdraw',
    account,
    reserve,
    mint: USDC,
    decimals: 6,
    estimatedRaw: 1_000_000_000n,
    limited: false,
    ...extra
  }),
  withdrawn = {...settled, kind: 'kamino-withdraw', netRaw: '970000000', depositLamports: 0, returnedLamports: 24_165_120};
async function kamino(options = {}, {deposits = [atKamino()], answer = 'CLAIM', rows = [withdrawn]} = {}) {
  const lines = [],
    calls = [];
  const result = await claimDeposits(
    KAMINO,
    {wallet, deposits: [deposit(), ...deposits, trade()], saveDeposits: [deposit()]},
    {address: wallet},
    {
      log: (l) => lines.push(l),
      ask: async () => answer,
      rpcUrl: RPC,
      maxFeeBps: 1000,
      direct: {
        DIRECT_KINDS: {'kamino-withdraw': 300},
        SECURITY_CODES: [],
        claimDirect: async (o) => {
          calls.push(o);
          rows.forEach(o.onStep);
          return rows;
        }
      },
      authorityKeys: {mainnet: authorityKey},
      authorizationBytes: authorization(),
      ...options
    }
  );
  return {result, lines: lines.join('\n'), calls};
}
test('a Kamino deposit is withdrawn on its own, and the SOL of the closed position is shown', async () => {
  const {result, lines, calls} = await kamino();
  assert.deepEqual(result, [withdrawn]);
  assert.deepEqual([calls[0].kinds, calls[0].accounts], [['kamino-withdraw'], [account]]);
  assert.match(lines, /Kamino is open, and a deposit earns until you withdraw it/);
  assert.match(lines, /1000 USDC · service fee 30 USDC · you receive about 970 USDC/);
  assert.match(lines, /\+970 USDC · 0\.02416512 SOL back from the closed position · SSS/);
  assert.doesNotMatch(lines, /Save|old trades/);
  assert.match(depositLine({...withdrawn, partial: true}, String), /stays at Kamino/);
});
test('Kamino deposits need their own flag, and count in the exit code', async () => {
  assert.equal((await kamino({}, {answer: ''})).calls.length, 0);
  assert.equal((await kamino({yes: true})).calls.length, 0);
  assert.equal((await kamino({yes: true, allowed: true})).calls.length, 1);
  assert.equal(parseArgs(['claim', '--keypair', 'f', '--yes', '--kamino']).options.kamino, true);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--kamino']), /--yes/);
  assert.throws(() => parseArgs(['claim', '--keypair', 'f', '--yes', '--kamino', '--every', '6h']), /leave out/);
  const code = (extra) => exitCode({complete: true, ...extra});
  assert.equal(code({kamino: [withdrawn]}), 0);
  assert.equal(code({kamino: [{state: 'pending'}]}), 3);
  assert.equal(code({kaminoError: 'x', refused: true}), 4);
});
