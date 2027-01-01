import { test } from 'node:test';
import assert from 'node:assert/strict';
import { expectedModules } from 'solsaver-sdk';
import { runScan, reportOthers } from '../cli/scan.mjs';
import { main } from '../cli/solsaver.mjs';
const wallet = '11111111111111111111111111111111',
  id = 'b'.repeat(48);
function fixture(t, accounts = []) {
  const modules = Object.fromEntries(
    expectedModules.map((name) => [
      name,
      { status: 'complete', findings: [{ private: 'private-finding' }] },
    ]),
  );
  const urls = [],
    handoffs = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    urls.push(url);
    if (url.endsWith('/release')) return Response.json({});
    if (url.endsWith('/wallet-handoff')) {
      handoffs.push(JSON.parse(init.body));
      return Response.json({ token: id, expiresAt: Date.now() + 60000 });
    }
    assert.equal(url, 'https://solsaver.site/api/scans');
    assert.equal(JSON.parse(init.body).deep, true);
    return Response.json({
      wallet,
      id,
      quickStatus: 'complete',
      quick: { wallet, complete: true, accounts },
      deepStatus: 'complete',
      history: { status: 'complete', nonces: [], findings: [], errors: [] },
      protocols: { status: 'complete', modules },
    });
  });
  return { modules, urls, handoffs };
}
test('all modules use the same deep scan with no signing or private output', async (t) => {
  const { urls, modules } = fixture(t);
  let result;
  const run = () =>
    runScan(
      { wallet, json: true },
      { isTTY: false },
      (s) => (result = JSON.parse(s)),
    );
  assert.equal(await run(), 0);
  assert.equal(result.modules.length, 44);
  assert.deepEqual(
    result.modules.map((m) => m.name),
    expectedModules,
  );
  assert(!JSON.stringify(result).includes('private-finding'));
  assert(!JSON.stringify(result).includes(wallet));
  assert(!JSON.stringify(result).includes(id));
  assert(urls.every((u) => u.endsWith('/scans') || u.endsWith('/release')));
  for (const name of expectedModules) {
    const m = modules[name];
    delete modules[name];
    assert.equal(await run(), 2);
    assert(result.modules.every((x) => x.route === 'hold'));
    modules[name] = m;
  }
});
test('interactive review requires a complete scan and stays out of stdout', async (t) => {
  const { modules, urls, handoffs } = fixture(t);
  let privateText = '',
    out = '';
  const run = () =>
    runScan(
      { wallet, review: true },
      { isTTY: true, write: (s) => (privateText += s) },
      (s) => (out += s),
    );
  modules['jupiter-dca'].status = 'partial';
  assert.equal(await run(), 2);
  assert(!urls.some((u) => u.endsWith('handoff')));
  modules['jupiter-dca'].status = 'complete';
  assert.equal(await run(), 0);
  assert(privateText.includes('#handoff=' + id));
  assert(!out.includes(id));
  // The link opens Claim all once the wallet is connected, and carries no accounts.
  assert.deepEqual(handoffs, [{ purpose: 'browser', recovery: { recoverAll: true } }]);
  assert.match(privateText, /opens Claim all/);
});
test('scan rejects signing flags, redirection and unsafe quote parameters before network access', async (t) => {
  const { urls } = fixture(t);
  for (const args of [
    ['--keypair', 'file'],
    ['--yes'],
    ['--api', 'https://bad.test'],
    ['--json', '--review'],
    ['--quote', '--json'],
  ])
    await assert.rejects(main(['scan', '--wallet', wallet, ...args]));
  await assert.rejects(
    runScan({ wallet, quote: true }, { isTTY: true }),
    /min-net/,
  );
  assert.equal(urls.length, 0);
});
test('explicit quote returns only a private code and never requests a signature', async (t) => {
  const account = 'So11111111111111111111111111111111111111112',
    token = 'd'.repeat(48);
  const modules = Object.fromEntries(
    expectedModules.map((name) => [name, { status: 'complete', findings: [] }]),
  );
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push(url);
    if (url.endsWith('/api/config'))
      return Response.json({
        network: 'mainnet-beta',
        bulk: { minAccounts: 1 },
      });
    if (url.endsWith('/release')) return Response.json({});
    if (url.endsWith('/bulk'))
      return Response.json({
        id: 'c'.repeat(48),
        wallet,
        token,
        serviceWallet: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
        expired: false,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        serviceFeeBps: 1000,
        batches: 1,
        transactionVersion: 1,
        estimate: { grossLamports: 2039280, accounts: 1, close: 1, excess: 0 },
      });
    assert(url.endsWith('/api/scans'));
    assert(JSON.parse(init.body).deep);
    return Response.json({
      wallet,
      id,
      quickStatus: 'complete',
      quick: {
        wallet,
        complete: true,
        accounts: [{ account, status: 'candidate', lamports: 2039280 }],
      },
      deepStatus: 'complete',
      history: { status: 'complete', nonces: [], findings: [], errors: [] },
      protocols: { status: 'complete', modules },
    });
  });
  let privateText = '',
    out = '';
  const run = (cap) =>
    runScan(
      {
        wallet,
        quote: true,
        'max-fee-percent': cap,
        'min-net-lamports': '1000000',
      },
      { isTTY: true, write: (s) => (privateText += s) },
      (s) => (out += s),
    );
  await assert.rejects(run('9.99'), { code: 'FEE_LIMIT' });
  assert(!privateText.includes(token));
  assert.equal(await run('10'), 0);
  assert(privateText.includes(token));
  assert(!out.includes(token));
  assert(out.includes('1740852'));
  assert(!calls.some((u) => u.endsWith('/submit')));
});
test('the plain report says what to do next and stays exact', async (t) => {
  fixture(t);
  let out = '';
  assert.equal(
    await runScan({ wallet }, { isTTY: false }, (s) => (out += s + '\n')),
    0,
  );
  assert.match(out, /all 44 sources checked/);
  assert.match(out, /Worth a review/);
  assert.match(out, /https:\/\/solsaver\.site/);
  assert(!out.includes('private-finding'));
});

test('locked positions are inventory until LP fees are available, and incomplete scans stay on hold', async t => {
  const {modules} = fixture(t);
  const lock = modules['raydium-locked-cpmm'];
  let result;
  const read = async () => {
    await runScan({wallet, json:true}, {isTTY:false}, line=>{result=JSON.parse(line)});
    return result.modules.find(m=>m.name==='raydium-locked-cpmm').route;
  };
  assert.equal(await read(), 'inventory');
  lock.findings = [{incomeKinds:['lp-fees']}];
  assert.equal(await read(), 'owner-review');
  lock.status = 'partial';
  assert.equal(await read(), 'hold');
});

test('stake-only scans show exact amounts and that the wallet file can claim them', async (t) => {
  const { modules } = fixture(t);
  const stake = modules['stake-withdraw-authority'];
  stake.findings = [{ account: wallet, lamports: 1234567891, excessLamports: 1000001 }];
  const lines = [];
  const scan = json => runScan({wallet, json}, {isTTY:false}, line => lines.push(line));
  await scan(true);
  const result = JSON.parse(lines.pop());
  assert.equal(result.stakeLamports, '1000001');
  assert.equal(result.stakeAccounts, 1);
  assert.equal(result.bulk.bulkGrossLamports, '0');
  await scan(false);
  assert.match(lines.join(' '), /0\.001000001 SOL/);
  assert.match(lines.join(' '), /in 1 other find\. .*claim --keypair/);
  stake.findings = [{ account: wallet, lamports: 1234567891, withdrawable: true }];
  lines.length = 0;
  await scan(false);
  assert.match(lines.join(' '), /1\.234567891 SOL/);
  assert.match(lines.join(' '), /claim --keypair/);
});

test('a scan shows Save deposits that can be withdrawn, in their own token', async (t) => {
  const { modules } = fixture(t);
  for (const m of Object.values(modules)) m.findings = [];
  modules['save-solend'].findings = [{
    account: wallet, borrowEntries: 0,
    deposits: [{reserve: wallet, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', decimals: 6, estimatedRaw: '2500000001', withdrawable: true}],
  }];
  const lines = [];
  await runScan({wallet}, {isTTY:false}, line => lines.push(line));
  assert.match(lines.join(' '), /Deposit in Save.*2500\.000001 USDC before fees/);
  assert.match(lines.join(' '), /claim --keypair/);
});

test('a partial follow-up scan cannot offer buffer closure or create a review link', async () => {
  const keep = {report: {claims: [{kind: 'buffer-close'}]}};
  let links = 0;
  const result = {
    routes: {complete: false, modules: [], historyRows: 1, nonceRows: 1},
    claims: [{kind: 'buffer-close'}],
    createReviewLink: async () => { links++; return {url: 'private'}; },
  };
  const run = () => reportOthers(wallet, {}, {
    interactive: true, keep, log() {}, sdk: {scanFull: async () => result},
  });
  assert.equal((await run()).complete, false);
  assert.equal(keep.report, undefined);
  assert.equal(links, 0);
  result.routes.complete = true;
  assert.equal((await run()).complete, true);
  assert.equal(keep.report, result);
  assert.equal(links, 1);
});

test('web-only token actions stay visible without inflating bulk or leaking addresses', async t => {
  const {modules} = fixture(t, [
    {account: wallet, status:'candidate', lamports:500, tokenOwnerMatches:false, closeAuthorityMatches:true},
    {account:'So11111111111111111111111111111111111111112', status:'review', harvestable:true, closureBlocked:true, lamports:500}
  ]);
  for (const m of Object.values(modules)) m.findings = [];
  const lines = [];
  const scan = json => runScan({wallet,json}, {isTTY:false}, line=>lines.push(line));
  await scan(true);
  const summary = JSON.parse(lines.pop());
  assert.equal(summary.closeOnlyReviewAccounts,1);
  assert.equal(summary.withheldReviewAccounts,1);
  assert.equal(summary.bulk.bulkGrossLamports,'0');
  await scan(false);
  assert.match(lines.join(' '), /Close authority only.*Token-2022.*--review/);
  assert.doesNotMatch(lines.join(' '), /claim --keypair|111111111/);
  modules['program-buffers'].findings = [{account:wallet,lamports:500}];
  await scan(false);
  assert.match(lines.join(' '), /claim --keypair/);
});
