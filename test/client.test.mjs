// Security tests for the client. The transactions in vectors.json are real v1 transactions built
// by SOLSAVER's server compiler: one honest batch and tampered ones the client must refuse.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {getCompiledTransactionMessageDecoder, getTransactionDecoder} from '@solana/kit';
import {readFileSync} from 'node:fs';
import {decodePlan, verifyAgainstChain, verifySimulation, VerifyError} from '../cli/verify.mjs';
import {verifyRecipientAuthorization} from '../cli/recipient-authorization.mjs';
import {claim, finalReport, parseArgs, exitCode, rpcHost} from '../cli/solsaver.mjs';
import {BULK_AUTHORITY_KEYS} from '../cli/authority.mjs';
import {createTestAuthorization} from './authorization-helper.mjs';

const v = JSON.parse(readFileSync(new URL('./vectors.json', import.meta.url), 'utf8'));
const bytes = base64 => Buffer.from(base64, 'base64');
const expected = {operator: v.operator, serviceWallet: v.serviceWallet, kind: 'token', accounts: v.accounts};
const rpcAccount = info => ({lamports: info.lamports, owner: info.owner, data: [info.data, 'base64']});
// An RPC stand-in serving the batch accounts in a chosen state.
const chain =
  (state = () => v.holdings.empty) =>
  async (method, params) => {
    if (method === 'getMultipleAccounts')
      return {
        context: {slot: 1},
        value: params[0].map(key =>
          key === v.operator || key === v.serviceWallet
            ? {lamports: 1_000_000_000, owner: '11111111111111111111111111111111', data: ['', 'base64']}
            : rpcAccount(state(key))
        )
      };
    if (method === 'getMinimumBalanceForRentExemption') return v.rentLamports;
    throw Error('Unexpected RPC method ' + method);
  };

test('an honest batch decodes to its closures and one bounded service transfer', () => {
  const plan = decodePlan(bytes(v.good.wire), expected);
  assert.equal(plan.closes.length, v.accounts.length);
  assert.equal(plan.serviceLamports, BigInt(v.good.service));
});

for (const vector of v.refused)
  test('refuses to sign ' + vector.name, () => {
    assert.throws(
      () => decodePlan(bytes(vector.wire), expected),
      error => error instanceof VerifyError && error.message.includes(vector.error)
    );
  });

test('the service share is bounded by what your own RPC says the accounts hold', async () => {
  const good = decodePlan(bytes(v.good.wire), expected);
  const checked = await verifyAgainstChain(good, {operator: v.operator, serviceFeeBps: 1000}, chain());
  assert.equal(checked.grossLamports, BigInt(v.grossLamports));
  const over = decodePlan(bytes(v.overRate.wire), expected);
  await assert.rejects(
    verifyAgainstChain(over, {operator: v.operator, serviceFeeBps: 1000}, chain()),
    /above 10%/
  );
});

test('refuses accounts that still hold tokens or belong to someone else', async () => {
  const good = decodePlan(bytes(v.good.wire), expected),
    second = v.accounts[1];
  await assert.rejects(
    verifyAgainstChain(
      good,
      {operator: v.operator, serviceFeeBps: 1000},
      chain(key => (key === second ? v.holdings.holdsTokens : v.holdings.empty))
    ),
    /still holds tokens/
  );
  await assert.rejects(
    verifyAgainstChain(
      good,
      {operator: v.operator, serviceFeeBps: 1000},
      chain(key => (key === second ? v.holdings.otherAuthority : v.holdings.empty))
    ),
    /not owned by your wallet/
  );
});

test('refuses a simulation whose balance changes differ from the verified recovery', async () => {
  const good = decodePlan(bytes(v.good.wire), expected),
    options = {operator: v.operator, serviceWallet: v.serviceWallet, serviceFeeBps: 1000};
  const checked = await verifyAgainstChain(good, options, chain());
  const fee = Number(good.priorityLamports) + 5000;
  const simulated = service => async (method, params) => {
    if (method === 'getFeeForMessage') return {value: fee};
    if (method === 'simulateTransaction') {
      const net = v.grossLamports - fee - service;
      return {
        value: {
          err: null,
          accounts: [
            {lamports: 1_000_000_000 + net},
            {lamports: 1_000_000_000 + service},
            ...v.accounts.map(() => null)
          ]
        }
      };
    }
    return chain()(method, params);
  };
  // Within the rate after network fees, the honest simulation passes.
  const allowed = Math.floor(((v.grossLamports - fee) * 1000) / 10000);
  const honest = {...good, serviceLamports: BigInt(allowed)};
  await verifySimulation(bytes(v.good.wire), honest, checked, options, simulated(allowed));
  // The simulation paying the service more than the transaction says is refused.
  await assert.rejects(
    verifySimulation(bytes(v.good.wire), honest, checked, options, simulated(allowed + 1)),
    /Simulation does not match/
  );
});

test('balance changes come from the simulation itself, so parallel batches landing in between do not stop a claim', async () => {
  const good = decodePlan(bytes(v.good.wire), expected),
    options = {operator: v.operator, serviceWallet: v.serviceWallet, serviceFeeBps: 1000};
  const checked = await verifyAgainstChain(good, options, chain());
  const fee = Number(good.priorityLamports) + 5000;
  const allowed = Math.floor(((v.grossLamports - fee) * 1000) / 10000);
  const honest = {...good, serviceLamports: BigInt(allowed)};
  const keys = getCompiledTransactionMessageDecoder()
    .decode(getTransactionDecoder().decode(bytes(v.good.wire)).messageBytes)
    .staticAccounts.map(String);
  // Another batch of this claim landed after the balance read: the wallet already holds 0.5 SOL more.
  const simulated = (net, service) => async (method, params) => {
    if (method === 'getFeeForMessage') return {value: fee};
    if (method === 'simulateTransaction') {
      const pre = keys.map(key => (key === v.operator ? 1_500_000_000 : key === v.serviceWallet ? 1_000_000_000 : 1));
      const post = keys.map((key, i) =>
        key === v.operator ? pre[i] + net : key === v.serviceWallet ? pre[i] + service : pre[i]
      );
      return {
        value: {
          err: null,
          preBalances: pre,
          postBalances: post,
          accounts: [
            {lamports: 1_500_000_000 + net},
            {lamports: 1_000_000_000 + service},
            ...v.accounts.map(() => null)
          ]
        }
      };
    }
    return chain()(method, params);
  };
  const net = v.grossLamports - fee - allowed;
  await verifySimulation(bytes(v.good.wire), honest, checked, options, simulated(net, allowed));
  await assert.rejects(
    verifySimulation(bytes(v.good.wire), honest, checked, options, simulated(net - 1, allowed + 1)),
    /Simulation does not match/
  );
  await assert.rejects(
    verifySimulation(bytes(v.good.wire), honest, checked, options, simulated(net + 1, allowed)),
    /Simulation does not match/
  );
});

test('the recipient authorization must be signed by the authority and be current', async () => {
  const signed = await createTestAuthorization(v.serviceWallet);
  try {
    assert.equal(
      verifyRecipientAuthorization(signed.envelope, signed.authorityKey, {cluster: 'mainnet'}).serviceWallet,
      v.serviceWallet
    );
    assert.throws(
      () => verifyRecipientAuthorization(signed.envelope, v.thief, {cluster: 'mainnet'}),
      /signature is invalid/
    );
    assert.throws(
      () => verifyRecipientAuthorization(signed.envelope, signed.authorityKey, {cluster: 'devnet'}),
      /different cluster/
    );
    assert.throws(
      () =>
        verifyRecipientAuthorization(signed.envelope, signed.authorityKey, {
          cluster: 'mainnet',
          now: Date.now() + 7200000
        }),
      /expired/
    );
    const altered = JSON.parse(signed.envelope);
    altered.payload = Buffer.from(JSON.stringify({serviceWallet: v.thief})).toString('base64');
    assert.throws(
      () =>
        verifyRecipientAuthorization(Buffer.from(JSON.stringify(altered)), signed.authorityKey, {
          cluster: 'mainnet'
        }),
      /signature is invalid/
    );
  } finally {
    await signed.close();
  }
});

test('the client trusts only its built-in authority key, whatever the site sends', async () => {
  assert.match(BULK_AUTHORITY_KEYS.mainnet, /^[1-9A-HJ-NP-Za-km-z]{32,44}$/);
  const forged = await createTestAuthorization(v.thief);
  let signed = 0;
  const signer = {
    address: v.operator,
    signTransactions: async () => {
      signed++;
      return [];
    }
  };
  const site = async url =>
    String(url).includes('/api/bulk-authorization')
      ? Response.json({authorization: forged.envelope.toString('utf8')})
      : Response.json({result: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'});
  const options = {job: 'a'.repeat(48), keypair: 'memory', signer, yes: true, rpc: 'https://rpc.test'};
  try {
    // A site that sends an authorization signed by another key is refused before anything else.
    await assert.rejects(claim(options, {fetcher: site, log: () => {}}), /signature is invalid/);
    // A key passed on the command line may not replace the built-in one.
    await assert.rejects(
      claim({...options, 'authority-key': forged.authorityKey}, {fetcher: site, log: () => {}}),
      /does not match the key published/
    );
    assert.equal(signed, 0);
  } finally {
    await forged.close();
  }
});

test('the final report names closed, kept, skipped, failed and open work and the next step', () => {
  const base = {
    done: {closed: 2400, withdrawn: 60, netLamports: 1, serviceLamports: 1},
    skipped: 0,
    states: {}
  };
  assert.match(
    finalReport({...base, complete: true}).join('\n'),
    /2400 accounts closed, 60 kept open[\s\S]*Everything is claimed/
  );
  const failed = finalReport({...base, states: {failed: 1}, failed: {transactions: 1, accounts: 48}}).join(
    '\n'
  );
  assert.match(failed, /failed three times[\s\S]*new bulk claim/);
  assert.doesNotMatch(failed, /Run the same command again/);
  assert.match(finalReport({...base, states: {pending: 1}}).join('\n'), /Run the same command again/);
  assert.match(finalReport({...base, states: {blocked: 1}}).join('\n'), /contact support/);
  assert.deepEqual(parseArgs(['claim', '--job', 'x', '--yes']), {
    command: 'claim',
    options: {job: 'x', yes: true}
  });
});

test('exit codes tell scripts whether everything was claimed, and RPC keys are never printed', () => {
  assert.equal(exitCode({complete: true, states: {finalized: 3}}), 0);
  assert.equal(exitCode({dryRun: true, states: {pending: 9}}), 0);
  assert.equal(exitCode({complete: false, states: {failed: 1}, failed: {transactions: 1}}), 2);
  assert.equal(exitCode({complete: true, states: {finalized: 2}, skipped: 4}), 2);
  assert.equal(exitCode({states: {submitted: 1}}), 3);
  assert.equal(exitCode({states: {blocked: 1}}), 3);
  assert.equal(rpcHost('https://mainnet.helius-rpc.com/?api-key=secret-key'), 'mainnet.helius-rpc.com');
  assert.deepEqual(parseArgs(['claim', '--json']), {command: 'claim', options: {json: true}});
});

test('automation guard receives independently verified amounts and can refuse before signing', async () => {
  const auth = await createTestAuthorization(v.serviceWallet);
  let signs = 0,
    submits = 0,
    checked = 0;
  const fee = 10000,
    service = v.good.service,
    gross = v.grossLamports + 100000 * v.accounts.length;
  const rpc = chain(() => ({...v.holdings.empty, lamports: v.holdings.empty.lamports + 100000}));
  const site = async (url, init) => {
    if (url === 'https://rpc.test') {
      const {method, params} = JSON.parse(init.body);
      let result;
      if (method === 'getGenesisHash') result = '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
      else if (method === 'getFeeForMessage') result = {value: fee};
      else if (method === 'simulateTransaction')
        result = {
          value: {
            err: null,
            accounts: [
              {lamports: 1000000000 + gross - fee - service},
              {lamports: 1000000000 + service},
              ...v.accounts.map(() => null)
            ]
          }
        };
      else result = await rpc(method, params);
      return Response.json({result});
    }
    if (url.endsWith('/submit')) submits++;
    if (url.endsWith('/next'))
      return Response.json({
        plan: {id: 'b'.repeat(48), transaction: v.good.wire, kind: 'token', accounts: v.accounts}
      });
    return Response.json({
      wallet: v.operator,
      serviceWallet: v.serviceWallet,
      serviceFeeBps: 1000,
      batches: 1,
      estimate: {accounts: v.accounts.length, close: v.accounts.length, excess: 0, grossLamports: gross}
    });
  };
  try {
    await assert.rejects(
      claim(
        {
          ...auth.options,
          job: 'a'.repeat(48),
          keypair: 'memory',
          signer: {
            address: v.operator,
            signTransactions: async () => {
              signs++;
              throw Error('unexpected');
            }
          },
          rpc: 'https://rpc.test',
          yes: true,
          parallel: 1,
          beforeSign(batch) {
            checked++;
            assert.equal(batch.networkFeeLamports, 10000n);
            assert.equal(batch.grossLamports, BigInt(gross));
            return false;
          }
        },
        {fetcher: site, log: () => {}, authorityKeys: {mainnet: auth.authorityKey}}
      ),
      /Local recovery policy refused/
    );
    await assert.rejects(claim({
      ...auth.options, job: 'a'.repeat(48), keypair:'memory',
      signer:{address:v.operator, signTransactions(){ signs++; throw Error('unexpected'); }},
      rpc:'https://rpc.test', yes:true, parallel:1, 'min-net-sol':'1000'
    }, {fetcher:site,log:()=>{},authorityKeys:{mainnet:auth.authorityKey}}), /below --min-net-sol/);
    // A bot's timer: a batch under the minimum is left for later and the next round still runs. Any
    // other refused check stops the timer.
    let rounds = 0;
    const timer = extra => autoClaim({every: '1h', yes: true}, {
      log() {}, sleep: async () => {}, rounds: 2,
      run: () => { rounds++; return claim({
        ...auth.options, job: 'a'.repeat(48), keypair: 'memory',
        signer: {address: v.operator, signTransactions() { signs++; throw Error('unexpected'); }},
        rpc: 'https://rpc.test', yes: true, parallel: 1, ...extra
      }, {fetcher: site, log: () => {}, authorityKeys: {mainnet: auth.authorityKey}}); }
    });
    assert.equal(await timer({'min-net-sol': '1000'}), 0);
    assert.equal(rounds, 2);
    rounds = 0;
    await assert.rejects(timer({beforeSign: () => false}), /Local recovery policy refused/);
    assert.equal(rounds, 1);
    const changing = {address: v.operator, signTransactions() { signs++; throw Error('unexpected'); }};
    await assert.rejects(claim({
      ...auth.options, job: 'a'.repeat(48), keypair: 'memory', signer: changing,
      rpc: 'https://rpc.test', yes: true, parallel: 1,
      beforeSign() { changing.address = v.serviceWallet; return true; }
    }, {fetcher: site, log: () => {}, authorityKeys: {mainnet: auth.authorityKey}}), /Signing wallet changed/);
    assert.equal(checked, 1);
    assert.equal(signs, 0);
    assert.equal(submits, 0);
  } finally {
    await auth.close();
  }
});

test('one lamport stays visible and partial results never promise full recovery', () => {
  const text = finalReport({
    done: {netLamports: 1, serviceLamports: 1000000001},
    complete: true,
    skipped: 2
  }).join(' ');
  assert.match(text, /0\.000000001 SOL to you/);
  assert.match(text, /1\.000000001 SOL service share/);
  assert.doesNotMatch(text, /Everything is claimed/);
});

import {autoClaim, guardedRound} from '../cli/solsaver.mjs';
import {directPolicy} from '../cli/direct.mjs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

test('a pending round stops the timer even with no token claim', async () => {
  for (const result of [{states:{submitted:1}}, {nothingToClaim:true,stake:[{state:'pending'}]}]) {
    let rounds = 0;
    const code = await autoClaim({every:'1h',yes:true}, {
      log(){}, rounds:3, sleep:async()=>{}, run:async()=>{ rounds++; return result; }
    });
    assert.equal(code,3);
    assert.equal(rounds,1);
  }
});

test('direct signing checks actual wallet delta, exact message and one-time use', async () => {
  let signs = 0;
  const signer = {address:v.operator, async signTransactions(){
    signs++;
    return [{[v.operator]:new Uint8Array(64)}];
  }};
  const rpc = 'https://rpc.test';
  const tx = getTransactionDecoder().decode(bytes(v.good.wire));
  const policy = directPolicy(signer,rpc,async (_,init) =>
    Response.json({result:{value:JSON.parse(init.body).method === 'getMultipleAccounts'
      ? [{lamports:100}] : {err:null,accounts:[{lamports:150}]}}}),51n);
  const simulate = async p => {
    await p.fetcher(rpc,{body:JSON.stringify({method:'getMultipleAccounts',params:[[v.operator]]})});
    await p.fetcher(rpc,{body:JSON.stringify({method:'simulateTransaction',
      params:[v.good.wire,{accounts:{addresses:[v.operator]}}]})});
  };
  await simulate(policy);
  await assert.rejects(policy.signer.signTransactions([tx]),/BELOW_MINIMUM/);
  assert.equal(signs,0);
  const equal = directPolicy(signer,rpc,async (_,init) =>
    Response.json({result:{value:JSON.parse(init.body).method === 'getMultipleAccounts'
      ? [{lamports:100}] : {err:null,accounts:[{lamports:150}]}}}),50n);
  await simulate(equal);
  await assert.rejects(equal.signer.signTransactions([{messageBytes:Buffer.alloc(2)}]),/SIMULATION_MISMATCH/);
  await simulate(equal);
  await equal.signer.signTransactions([tx]);
  await assert.rejects(equal.signer.signTransactions([tx]),/SIMULATION_MISMATCH/);
  assert.equal(signs,1);
});

test('restart requires matching settlement and independent finalized signature for bulk and direct', async t => {
  const dir = await mkdtemp(join(tmpdir(),'saver-auto-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const signature = '2'.repeat(88);
  let matched = false, finalized = false, calls = 0;
  const fetcher = async (url,init) => {
    if (url.endsWith('/status')) return Response.json({signature,status:'finalized',settlement:{matched}});
    const {method,params} = JSON.parse(init.body);
    if (method === 'getGenesisHash') return Response.json({result:'5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'});
    assert.equal(params[0][0],signature);
    return Response.json({result:{value:[{confirmationStatus:finalized?'finalized':'confirmed',err:null}]}});
  };
  const round = (fn=()=>{calls++;}) => guardedRound(v.operator,'https://rpc.test',fn,fetcher,dir);
  for (const route of ['bulk','scans']) {
    matched = finalized = false;
    calls = 0;
    await assert.rejects(round(async j=>{
      await assert.rejects(round(),/locked/);
      j.save('/api/'+route+'/'+'a'.repeat(48)+'/plans/'+'b'.repeat(48),signature);
      throw Error('connection lost');
    }),/reconcile/);
    await assert.rejects(round(),/reconcile/);
    matched = true;
    await assert.rejects(round(),/reconcile/);
    assert.equal(calls,0);
    finalized = true;
    await round();
    assert.equal(calls,1);
  }
});
