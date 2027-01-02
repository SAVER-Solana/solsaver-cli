#!/usr/bin/env node
// @ts-check
/**
 * SOLSAVER bulk claim: closes thousands of empty token accounts (and withdraws excess rent) for a
 * wallet whose key is on this machine. Your key never leaves this computer and is never sent to
 * SOLSAVER. Every transaction is decoded and checked against your own RPC before it is signed.
 *
 *   node solsaver-cli.cjs scan <address>
 *   node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json
 *   node solsaver-cli.cjs claim --job <code> --keypair ~/.config/solana/id.json
 *   node solsaver-cli.cjs status --job <code>
 *
 * The service wallet and maximum rate come from an authorization signed by the authority key in
 * cli/authority.mjs, which is compiled into this client from the public repository.
 *
 * Options: --api <url> (default https://solsaver.site), --rpc <url> (default public mainnet),
 * --parallel <1-8> (default 4), --max-fee-percent <n> (default 10), --yes (skip the confirmation),
 * --dry-run (check the first batch without signing).
 */
import {readFile} from 'node:fs/promises';
import {existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
import {createInterface} from 'node:readline/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {createKeyPairSignerFromBytes, getTransactionDecoder, getTransactionEncoder} from '@solana/kit';
import {
  decodePlan,
  encodeBase58,
  verifyAgainstChain,
  verifySimulation,
  validAddress,
  VerifyError
} from './verify.mjs';
import {verifyRecipientAuthorization} from './recipient-authorization.mjs';
import {BULK_AUTHORITY_KEYS} from './authority.mjs';
import {formatPercent, pricingSentence} from './pricing.mjs';
import {findJob, reportOthers} from './scan.mjs';
import {claimFinds, claimOthers} from './direct.mjs';
import {DEPOSIT_APPS, claimDeposits} from './deposits.mjs';

const VERSION = '1.18.1';
const GENESIS = {
  mainnet: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d',
  devnet: 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG'
};
// Keep at least six decimals and preserve single lamports in quotes and receipts.
function sol(/** @type {number | bigint} */ lamports) {
  if (typeof lamports !== 'bigint' && !Number.isSafeInteger(lamports))
    throw new VerifyError('Invalid SOL amount. Check the receipt before continuing.');
  const n = BigInt(lamports),
    abs = n < 0n ? -n : n;
  const decimals = String(abs % 1000000000n)
    .padStart(9, '0')
    .replace(/0{1,3}$/, '');
  return (n < 0n ? '-' : '') + abs / 1000000000n + '.' + decimals + ' SOL';
}
function requestSignal(/** @type {AbortSignal | undefined} */ signal) {
  const timeout = AbortSignal.timeout(30000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}
/** The host of an RPC URL, never its path or query, which may hold an API key. */
export function rpcHost(url) {
  try {
    return new URL(url).host || 'your RPC';
  } catch {
    return 'your RPC';
  }
}
const sleep = (/** @type {number} */ ms, /** @type {AbortSignal | undefined} */ signal = undefined) =>
  delay(ms, undefined, {signal});

// Refuse unrepresentable caps. Rounding up would permit a fee above the requested ceiling.
/** @param {string | number} input */
export function feeCapBps(input) {
  const value = String(input);
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) throw Error('Use a fee cap with at most two decimal places.');
  const [whole, part = ''] = value.split('.');
  const bps = Number(whole) * 100 + Number(part.padEnd(2, '0'));
  if (bps > 10000) throw Error('Invalid maximum fee percentage.');
  return bps;
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  const [command, ...rest] = argv,
    options = /** @type {Record<string, string | boolean>} */ ({});
  const flags = new Set([
    ...(command === 'scan' ? ['review', 'quote'] : []),
    ...(command === 'claim' ? ['stake', 'finds', 'buffers', 'save', 'kamino', 'trades'] : []),
    'yes',
    'dry-run',
    'help',
    'json'
  ]);
  const values = new Set([
    ...(command === 'scan' ? ['wallet', 'min-net-lamports'] : []),
    ...(command === 'claim' ? ['every', 'min-net-sol'] : []),
    'job',
    'keypair',
    'cluster',
    'authority-key',
    'recipient-authorization',
    'service-wallet',
    'api',
    'rpc',
    'parallel',
    'max-fee-percent',
    'poll-ms'
  ]);
  // The obvious argument may come first without its flag: scan ADDRESS, claim CODE, status CODE.
  if (command === 'scan' && validAddress(rest[0])) options.wallet = String(rest.shift());
  else if (['claim', 'status'].includes(command) && /^[a-f0-9]{48}$/.test(rest[0] ?? ''))
    options.job = String(rest.shift());
  if (command === 'scan' && rest[0] && !rest[0].startsWith('--'))
    throw Error('That is not a valid Solana address.');
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i],
      name = arg.slice(2);
    if (!arg.startsWith('--') || (!flags.has(name) && !values.has(name)))
      throw Error(
        'Unknown argument: ' +
          (arg.startsWith('--') ? arg.slice(0, 40) : 'use --option value') +
          '. Run --help to see the options.'
      );
    if (Object.hasOwn(options, name)) throw Error('Duplicate option --' + name);
    if (flags.has(name)) {
      options[name] = true;
      continue;
    }
    const value = rest[++i];
    if (!value?.trim() || value.startsWith('--')) throw Error('Missing value for --' + name);
    if (name === 'max-fee-percent') feeCapBps(value);
    if (name === 'parallel' && !/^[1-8]$/.test(value)) throw Error('Use --parallel 1 through 8.');
    if (name === 'every') intervalMs(value);
    if (name === 'min-net-sol') lamportsFromSol(value);
    options[name] = value;
  }
  if (options.yes && options['dry-run']) throw Error('Do not combine --yes and --dry-run.');
  if (options.stake && !options.yes)
    throw Error('Use --stake together with --yes. Without --yes the client asks about stake itself.');
  if (options.stake && options.job) throw Error('--stake claims the keypair wallet; leave out --job.');
  if (options.finds && !options.yes)
    throw Error('Use --finds together with --yes. Without --yes the client asks about each find itself.');
  if (options.finds && options.job) throw Error('--finds claims the keypair wallet; leave out --job.');
  if (options.finds && options.every && intervalMs(String(options.every)) < FULL_CHECK_MS)
    throw Error('--finds runs the full check every round. Use --every 6h or longer with it.');
  if (options.buffers && !options.yes)
    throw Error('Use --buffers together with --yes. Without --yes the client asks about buffers itself.');
  if (options.buffers && (options.job || options.every))
    throw Error(
      "--buffers closes the keypair wallet's leftover deploy buffers once; leave out --job and --every."
    );
  if (options.save && !options.yes)
    throw Error('Use --save together with --yes. Without --yes the client asks about Save deposits itself.');
  if (options.save && (options.job || options.every))
    throw Error("--save withdraws the keypair wallet's Save deposits once; leave out --job and --every.");
  if (options.kamino && !options.yes)
    throw Error('Use --kamino together with --yes. Without --yes the client asks about Kamino deposits itself.');
  if (options.kamino && (options.job || options.every))
    throw Error("--kamino withdraws the keypair wallet's Kamino deposits once; leave out --job and --every.");
  if (options.trades && !options.yes)
    throw Error('Use --trades together with --yes. Without --yes the client asks about old trades itself.');
  if (options.trades && (options.job || options.every))
    throw Error("--trades collects the keypair wallet's tokens from old trades once; leave out --job and --every.");
  return {command, options};
}

/** The shortest interval for rounds that check all sources. */
const FULL_CHECK_MS = 6 * 3600000;
/** --every 6h → milliseconds. From 10 minutes to 30 days. */
export function intervalMs(/** @type {string} */ value) {
  const m = /^([1-9]\d{0,4})(m|h|d)$/.exec(value);
  const ms = m ? Number(m[1]) * {m: 60000, h: 3600000, d: 86400000}[m[2]] : NaN;
  if (!(ms >= 600000 && ms <= 30 * 86400000))
    throw Error('Use --every with 10m to 30d, for example 6h or 1d.');
  return ms;
}
/** --min-net-sol 0.01 → lamports, exactly. */
export function lamportsFromSol(/** @type {string} */ value) {
  const m = /^(\d{1,6})(?:\.(\d{1,9}))?$/.exec(value);
  if (!m) throw Error('Use --min-net-sol with a SOL amount, for example 0.01.');
  return BigInt(m[1]) * 1000000000n + BigInt((m[2] || '').padEnd(9, '0'));
}

/** @param {string} base */
function api(base, fetcher = fetch, /** @type {AbortSignal | undefined} */ signal = undefined) {
  return async (/** @type {string} */ route, /** @type {any} */ body) => {
    for (let attempt = 0; ; attempt++) {
      let response;
      try {
        response = await fetcher(base + route, {
          redirect: 'error',
          method: body === undefined ? 'GET' : 'POST',
          headers: {
            'content-type': 'application/json',
            'user-agent': 'solsaver-cli/' + VERSION
          },
          signal: requestSignal(signal),
          ...(body === undefined ? {} : {body: JSON.stringify(body)})
        });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (attempt >= 5) throw error;
        await sleep(1000 * 2 ** attempt, signal);
        continue;
      }
      const data = await response.json().catch(() => ({}));
      // The server caps bulk work so website scans stay fast: wait briefly and ask again.
      if (response.status === 429 && data.code === 'BULK_BUSY' && attempt < 2000) {
        await sleep(250 + Math.floor(Math.random() * 250), signal);
        continue;
      }
      if (response.status === 429 || response.status >= 500) {
        if (attempt >= 6)
          throw Object.assign(Error(data.error || 'Service busy.'), {
            status: response.status
          });
        await sleep(1500 * 2 ** Math.min(attempt, 4), signal);
        continue;
      }
      if (!response.ok)
        throw Object.assign(Error(data.error || 'Request failed (' + response.status + ').'), {
          status: response.status,
          code: data.code
        });
      return data;
    }
  };
}

/** @param {string} url */
function jsonRpc(url, fetcher = fetch, /** @type {AbortSignal | undefined} */ signal = undefined) {
  let id = 0;
  return async (/** @type {string} */ method, /** @type {any[]} */ params) => {
    for (let attempt = 0; ; attempt++) {
      try {
        const response = await fetcher(url, {
          redirect: 'error',
          method: 'POST',
          headers: {'content-type': 'application/json'},
          signal: requestSignal(signal),
          body: JSON.stringify({jsonrpc: '2.0', id: ++id, method, params})
        });
        if (response.status === 429 || response.status >= 500)
          throw Error('RPC busy (' + response.status + ').');
        const data = await response.json();
        if (data.error)
          throw Object.assign(Error(data.error.message || 'RPC error.'), {
            rpc: true
          });
        return data.result;
      } catch (error) {
        if (signal?.aborted) throw error;
        if (/** @type {any} */ (error).rpc || attempt >= 5) throw error;
        await sleep(800 * 2 ** attempt, signal);
      }
    }
  };
}

/** @param {string} file */
// Every failure reading or parsing the keypair file gives the same fixed message: Node's own errors
// (a JSON syntax error, for one) can quote part of the file, and the file is the private key.
const KEYPAIR_ERROR = 'Invalid keypair file. Expected a valid Solana CLI keypair. No transaction was signed.';
export async function loadKeypair(file) {
  const path = file.startsWith('~/') ? homedir() + file.slice(1) : file;
  let bytes;
  try {
    bytes = JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    // A missing or unreadable file names only the path the user typed, never the contents.
    if (error?.code === 'ENOENT')
      throw Error('Keypair file not found: ' + file + '. No transaction was signed.');
    if (error?.code === 'EACCES')
      throw Error('Keypair file cannot be read: ' + file + '. No transaction was signed.');
    throw Error(KEYPAIR_ERROR);
  }
  if (
    !Array.isArray(bytes) ||
    bytes.length !== 64 ||
    bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  )
    throw Error(KEYPAIR_ERROR);
  try {
    return await createKeyPairSignerFromBytes(Uint8Array.from(bytes));
  } catch {
    throw Error(KEYPAIR_ERROR);
  }
}

/** Base network fee per transaction (one signature); a priority fee, if any, comes on top. */
const BASE_FEE_LAMPORTS = 5000;
/**
 * The confirmation screen's fee lines, in plain words: how the rate is made, what the service
 * takes, the network fees and what reaches the wallet. Every amount is an estimate from the scan;
 * each transaction shows its exact split before it is signed.
 * @param {any} summary the job summary from the server
 */
export function feeLines(summary) {
  const gross = Number(summary.estimate?.grossLamports) || 0,
    bps = summary.serviceFeeBps,
    network = (Number(summary.batches) || 0) * BASE_FEE_LAMPORTS,
    // The network fee is paid first in each transaction; the service share is taken from the rest.
    service = Number((BigInt(Math.max(0, gross - network)) * BigInt(bps)) / 10000n),
    pricing = summary.pricing,
    lines = [];
  if (pricing && Number.isSafeInteger(pricing.stepLamports) && Number.isSafeInteger(pricing.aboveBps))
    lines.push('Pricing:       ' + pricingSentence(summary.standardFeeBps, pricing));
  lines.push(
    'Service fee:   about ' +
      sol(service) +
      ' (' +
      formatPercent(bps) +
      (bps < summary.standardFeeBps ? ' overall, standard ' + formatPercent(summary.standardFeeBps) : '') +
      '), taken inside each transaction',
    'Network fees:  about ' +
      sol(network) +
      ' (' +
      BASE_FEE_LAMPORTS +
      ' lamports per transaction, plus any priority fee)',
    'You receive:   about ' + sol(Math.max(0, gross - network - service))
  );
  return lines;
}
/**
 * Runs a bulk claim. Exported for tests: `fetcher` replaces the network, `log` the console.
 * @param {Record<string, any>} options
 */
export async function claim(
  options,
  {fetcher = fetch, log = console.log, ask = askLine, authorityKeys = BULK_AUTHORITY_KEYS} = {}
) {
  const job = String(options.job || '');
  if (!/^[a-f0-9]{48}$/.test(job)) throw Error('Pass the bulk claim code from the SOLSAVER page with --job.');
  if (!options.keypair) throw Error('Pass your wallet keypair file with --keypair.');
  const cluster = String(options.cluster || 'mainnet');
  if (!Object.hasOwn(GENESIS, cluster)) throw Error('Use --cluster mainnet or devnet.');
  // The authority key is compiled into this client from the public repository. A key passed on
  // the command line may only repeat it, or stand in where none is published (Devnet labs).
  const pinned = authorityKeys[/** @type {'mainnet' | 'devnet'} */ (cluster)] || '',
    authorityKey = String(options['authority-key'] || pinned);
  if (!validAddress(authorityKey))
    throw Error(
      'No bulk authority key is published for ' +
        cluster +
        '. Pass an independently verified key with --authority-key.'
    );
  if (pinned && authorityKey !== pinned)
    throw new VerifyError('--authority-key does not match the key published with this client.');
  if (options['service-wallet'] !== undefined && !validAddress(String(options['service-wallet'])))
    throw Error('Pass the independently verified recipient with --service-wallet.');
  const cancellation = new AbortController(),
    base = String(options.api || 'https://solsaver.site').replace(/\/$/, ''),
    call = api(base, fetcher, cancellation.signal);
  // The signed authorization may come from a local file or from the site: either way it is only
  // accepted if the pinned authority signed it, so the site cannot substitute a recipient.
  const authorizationBytes = options['recipient-authorization']
    ? await readFile(String(options['recipient-authorization']))
    : Buffer.from(
        String((await call('/api/bulk-authorization?cluster=' + cluster))?.authorization ?? ''),
        'utf8'
      );
  let authorization;
  try {
    authorization = verifyRecipientAuthorization(authorizationBytes, authorityKey, {cluster});
  } catch (error) {
    throw new VerifyError(/** @type {Error} */ (error).message);
  }
  const serviceWallet = String(options['service-wallet'] || authorization.serviceWallet);
  if (authorization.serviceWallet !== serviceWallet)
    throw new VerifyError('The service wallet does not match the signed recipient authorization.');
  // An RPC URL often carries an API key: it can come from SOLSAVER_RPC, and only its host is shown.
  const rpcUrl = String(
    options.rpc ||
      (typeof process !== 'undefined' ? process.env.SOLSAVER_RPC : '') ||
      (cluster === 'devnet' ? 'https://api.devnet.solana.com' : 'https://api.mainnet-beta.solana.com')
  );
  const rpc = jsonRpc(rpcUrl, fetcher, cancellation.signal),
    parallel = options['dry-run'] ? 1 : Math.max(1, Math.min(8, Number(options.parallel || 4))),
    maxBps = feeCapBps(options['max-fee-percent'] ?? 10),
    pollMs = Math.max(10, Number(options['poll-ms'] ?? 2000));
  if (!Number.isSafeInteger(maxBps) || maxBps < 0 || maxBps > 10000)
    throw Error('Invalid maximum fee percentage.');
  if (!Number.isSafeInteger(parallel) || !Number.isSafeInteger(pollMs) || pollMs > 2_147_483_647)
    throw Error('Invalid parallel or polling setting.');
  if ((await rpc('getGenesisHash', [])) !== GENESIS[cluster])
    throw Error('The operator RPC is on the wrong cluster.');
  const signer = options.signer || (await loadKeypair(String(options.keypair)));
  const summary = await call('/api/bulk/' + job);
  if (summary.wallet !== signer.address)
    throw Error('This keypair is ' + signer.address + ', but the bulk claim is for ' + summary.wallet + '.');
  if (summary.serviceWallet !== serviceWallet || serviceWallet === signer.address)
    throw new VerifyError('The service wallet does not match the independently verified recipient.');
  if (
    !Number.isSafeInteger(summary.serviceFeeBps) ||
    summary.serviceFeeBps < 0 ||
    summary.serviceFeeBps > maxBps
  )
    throw new VerifyError(
      'Service rate ' + summary.serviceFeeBps / 100 + '% is above your --max-fee-percent.'
    );
  if (summary.serviceFeeBps > authorization.maxFeeBps)
    throw new VerifyError('Service rate exceeds the signed recipient authorization.');
  log('SOLSAVER bulk claim ' + VERSION);
  log('Wallet:        ' + summary.wallet);
  log(
    'Accounts:      ' +
      summary.estimate.accounts +
      ' (' +
      summary.estimate.close +
      ' to close, ' +
      summary.estimate.excess +
      ' with excess rent)'
  );
  log('Found:         about ' + sol(summary.estimate.grossLamports));
  for (const line of feeLines(summary)) log(line);
  log(
    'Transactions:  ' +
      summary.batches +
      ', ' +
      parallel +
      ' at a time. Each is checked against ' +
      rpcHost(rpcUrl) +
      ' before signing.'
  );
  log('Service wallet: ' + serviceWallet);
  if (summary.complete) {
    log('This bulk claim is already complete.');
    return summary;
  }
  if (summary.expired)
    throw Error(
      'This job expired. Check its status and reconcile any pending submissions before creating a new job.'
    );
  if (summary.states?.blocked)
    throw new VerifyError('This job has a financial discrepancy. Operator review is required.');
  if (!options.yes && !options['dry-run']) {
    const answer = await ask('Type CLAIM to start: ');
    if (answer.trim() !== 'CLAIM') throw Error('Cancelled. Nothing was signed.');
  }
  const totals = {
      transactions: 0,
      accounts: 0,
      net: 0n,
      service: 0n,
      failed: 0
    },
    rentCache = new Map();
  let verifiedPreview = false,
    stop = false,
    errors = 0;
  async function worker() {
    let waits = 0;
    while (!stop) {
      let next;
      try {
        next = await call('/api/bulk/' + job + '/next', {});
      } catch (error) {
        if (++errors >= 10) throw error;
        log('  Preparing failed, retrying: ' + /** @type {Error} */ (error).message);
        await sleep(3000, cancellation.signal);
        continue;
      }
      if (next.done) return;
      if (next.waiting) {
        if (++waits > 120)
          throw Error('Bulk submissions are still pending. Resume after checking their receipts.');
        await sleep(pollMs, cancellation.signal);
        continue;
      }
      waits = 0;
      const plan = next.plan,
        wire = Buffer.from(plan.transaction, 'base64');
      const decoded = decodePlan(wire, {
        operator: signer.address,
        serviceWallet,
        kind: plan.kind,
        accounts: plan.accounts
      });
      const checked = await verifyAgainstChain(
        decoded,
        {operator: signer.address, serviceFeeBps: summary.serviceFeeBps},
        rpc,
        rentCache
      );
      const simulation = await verifySimulation(
        wire,
        decoded,
        checked,
        {
          operator: signer.address,
          serviceWallet,
          serviceFeeBps: summary.serviceFeeBps
        },
        rpc
      );
      if (Date.now() >= authorization.expiresAt)
        throw new VerifyError('The signed recipient authorization has expired.');
      if (stop) return;
      const net = checked.grossLamports - checked.serviceLamports - simulation.networkFeeLamports;
      if (options['min-net-sol'] !== undefined && net < lamportsFromSol(String(options['min-net-sol'])))
        throw Object.assign(new VerifyError('Verified batch net is below --min-net-sol. Batch not signed.'), {
          code: 'BATCH_BELOW_MINIMUM'
        });
      if (options['dry-run']) {
        await call('/api/bulk/' + job + '/plans/' + plan.id + '/status');
        log(
          'Dry run: transaction ' +
            (next.index + 1) +
            ' checks out (' +
            plan.accounts.length +
            ' accounts, ' +
            sol(checked.grossLamports) +
            ', service ' +
            sol(checked.serviceLamports) +
            '). Nothing signed.'
        );
        verifiedPreview = true;
        stop = true;
        return;
      }
      // SDK automation supplies a local guard. It sees only independently verified amounts.
      if (
        options.beforeSign &&
        (await options.beforeSign(
          Object.freeze({
            accounts: Object.freeze([...plan.accounts]),
            kind: plan.kind,
            grossLamports: checked.grossLamports,
            serviceLamports: checked.serviceLamports,
            networkFeeLamports: simulation.networkFeeLamports
          })
        )) !== true
      )
        throw new VerifyError('Local recovery policy refused the batch.');
      const checkApproval = () => {
        if (signer.address !== summary.wallet)
          throw new VerifyError('Signing wallet changed. Review the job again.');
        if (Date.now() >= authorization.expiresAt)
          throw new VerifyError('The signed recipient authorization expired.');
      };
      if (stop) return;
      checkApproval();
      const tx = getTransactionDecoder().decode(wire),
        [signatures] = await signer.signTransactions([tx]),
        signed = Buffer.from(getTransactionEncoder().encode({...tx, signatures})).toString('base64');
      if (stop) return;
      if (Date.now() >= authorization.expiresAt)
        throw new VerifyError('The signed recipient authorization expired before submission.');
      if (
        options.beforeSubmit &&
        (await options.beforeSubmit(
          Object.freeze({
            signature: encodeBase58(signatures[signer.address]),
            accounts: Object.freeze([...plan.accounts]),
            kind: plan.kind
          })
        )) !== true
      )
        throw new VerifyError('Local recovery policy stopped submission.');
      if (stop) return;
      checkApproval();
      const base = '/api/bulk/' + job + '/plans/' + plan.id;
      options.journal?.save(base, encodeBase58(signatures[summary.wallet]));
      let result = await call(base + '/submit', {transaction: signed});
      for (
        let n = 0;
        !(result.status === 'finalized' && result.settlement) &&
        !['failed', 'rejected'].includes(result.status) &&
        n < 60;
        n++
      ) {
        await sleep(pollMs, cancellation.signal);
        result = await call(base + '/status');
      }
      totals.transactions++;
      if (result.status === 'finalized' && result.settlement?.matched === true) {
        const signature = encodeBase58(signatures[summary.wallet]);
        const {net: received, serviceFee} = result.settlement;
        if (
          !Number.isSafeInteger(received) ||
          !Number.isSafeInteger(serviceFee) ||
          BigInt(serviceFee) !== checked.serviceLamports ||
          BigInt(received) !== checked.grossLamports - checked.serviceLamports - simulation.networkFeeLamports
        )
          throw new VerifyError('Final amounts differ from the verified batch. Check job status.');
        if (result.signature !== signature)
          throw new VerifyError('Receipt signature mismatch. Check job status.');
        if (options.beforeSign || options.journal) {
          const status = (await rpc('getSignatureStatuses', [[signature], {searchTransactionHistory: true}]))
            ?.value?.[0];
          if (status?.confirmationStatus !== 'finalized' || status.err !== null)
            throw new VerifyError('Independent finality could not be established.');
        }
        options.journal?.clear();
        errors = 0;
        totals.accounts += plan.accounts.length;
        totals.net += BigInt(received);
        totals.service += BigInt(serviceFee);
        log(
          '[' +
            String(next.index + 1).padStart(String(next.batches).length) +
            '/' +
            next.batches +
            '] ' +
            plan.accounts.length +
            ' accounts · +' +
            sol(received) +
            ' · ' +
            (result.signature || '')
        );
      } else if (!['failed', 'rejected'].includes(result.status)) {
        throw Error('A submitted batch is unresolved. Check its status before continuing.');
      } else {
        totals.failed++;
        if (options.beforeSign || options.journal)
          throw Error('Automatic recovery stopped after a failed batch. Check status.');
        log(
          '[' +
            (next.index + 1) +
            '/' +
            next.batches +
            '] not confirmed (' +
            (result.error || result.status) +
            '). It will be retried.'
        );
        if (++errors >= 10)
          throw Error('Too many failed transactions in a row. Run the same command again later.');
      }
    }
  }
  if ((options.beforeSign || options.beforeSubmit || options.journal) && parallel !== 1)
    throw new VerifyError('Local recovery policy requires sequential execution.');
  const workers = Array.from({length: parallel}, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    stop = true;
    cancellation.abort();
    await Promise.allSettled(workers);
    log('Stopped. Check the bulk status for any submissions already sent before resuming.');
    throw error;
  }
  const final = await call('/api/bulk/' + job);
  if (options['dry-run']) {
    if (!verifiedPreview)
      throw Error('No batch was available to verify. Check the job status. Nothing was signed.');
    log('Dry run passed for the first available batch. Nothing was signed.');
    return {...final, dryRun: true};
  }
  log('');
  log(
    'Done this run: ' +
      totals.accounts +
      ' accounts in ' +
      totals.transactions +
      ' transactions, ' +
      sol(totals.net) +
      ' to your wallet.'
  );
  for (const line of finalReport(final)) log(line);
  return final;
}

/**
 * What happened to every account, and the one thing to do next.
 * @param {any} final the job summary from the server
 */
export function finalReport(final) {
  const done = final.done || {},
    closed = done.closed ?? done.accounts ?? 0,
    withdrawn = done.withdrawn ?? 0,
    states = final.states || {},
    open = (states.pending || 0) + (states.prepared || 0) + (states.preparing || 0) + (states.submitted || 0),
    lines = [
      'Whole bulk claim: ' +
        closed +
        ' accounts closed' +
        (withdrawn ? ', ' + withdrawn + ' kept open with their excess SOL withdrawn' : '') +
        '. ' +
        sol(done.netLamports || 0) +
        ' to you, ' +
        sol(done.serviceLamports || 0) +
        ' service share.'
    ];
  if (final.skipped) lines.push(final.skipped + ' accounts changed after the scan and were left untouched.');
  if (final.failed?.transactions)
    lines.push(
      final.failed.transactions +
        ' transactions (' +
        final.failed.accounts +
        ' accounts) failed three times and were left as they are. Scan the wallet again and start a new bulk claim to retry them.'
    );
  if (states.blocked)
    lines.push('A settlement differs from its review. Nothing more is sent: contact support@solsaver.site.');
  else if (open) lines.push('Some transactions are still open. Run the same command again to continue.');
  else if (final.complete && !final.skipped && !final.failed?.transactions)
    lines.push('Everything is claimed.');
  return lines;
}

/**
 * Exit codes for scripts and monitoring:
 * 0 finished and verified (or a passed dry run), 1 technical error, 2 finished with accounts left
 * (failed or skipped), 3 work still open or awaiting reconciliation, 4 a security check refused.
 */
export const EXIT_CODES = Object.freeze({
  done: 0,
  error: 1,
  partial: 2,
  pending: 3,
  refused: 4
});
/** @param {any} final the job summary from the server */
export function exitCode(final) {
  const stake = [
    ...(Array.isArray(final?.stake) ? final.stake : []),
    ...(Array.isArray(final?.finds) ? final.finds : []),
    ...(Array.isArray(final?.buffers) ? final.buffers : []),
    ...(Array.isArray(final?.save) ? final.save : []),
    ...(Array.isArray(final?.kamino) ? final.kamino : []),
    ...(Array.isArray(final?.deposits) ? final.deposits : [])
  ];
  if (stake.some((/** @type {any} */ r) => r.state === 'pending')) return EXIT_CODES.pending;
  if (final?.refused) return EXIT_CODES.refused;
  const stopped =
    final?.stakeError ||
    final?.findError ||
    final?.bufferError ||
    final?.saveError ||
    final?.kaminoError ||
    final?.depositError;
  if (final?.dryRun || final?.nothingToClaim)
    return stake.some((r) => r.state !== 'settled') || stopped
      ? EXIT_CODES.partial
      : EXIT_CODES.done;
  const states = final?.states || {},
    open = (states.pending || 0) + (states.prepared || 0) + (states.preparing || 0) + (states.submitted || 0);
  if (states.blocked || open) return EXIT_CODES.pending;
  if (final?.failed?.transactions || final?.skipped || stake.some((r) => r.state === 'failed'))
    return EXIT_CODES.partial;
  // Stake checked but not withdrawn (a lockup, a changed account, a failed read) is still there.
  if (stake.some((r) => r.state === 'skipped') || stopped)
    return EXIT_CODES.partial;
  return final?.complete ? EXIT_CODES.done : EXIT_CODES.pending;
}

async function askLine(/** @type {string} */ question, output = process.stdout) {
  const rl = createInterface({input: process.stdin, output});
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

const HELP = `SOLSAVER ${VERSION} · find and claim forgotten SOL. Your key never leaves this computer.

  scan <address>              See what a wallet can recover. Free, no key needed.
  claim --keypair <file>      Claim token accounts and deactivated stake: shows amounts and fees,
                              then asks before signing. Then checks all 44 sources and offers what
                              it finds: creator fees, extra SOL, empty app accounts, deploy
                              buffers, deposits in Save (formerly Solend) and Kamino, tokens
                              from old trades. Lists what is left.
  status <code>               Check a claim you started.
  modules                     List the 44 sources a full scan checks.
  operator                    Single-use recovery paths for bots (see the SDK guide).

Common options
  --dry-run                   Check the first transaction without signing.
  --rpc <url>                 Your own RPC for the checks (or set SOLSAVER_RPC).
  --max-fee-percent <n>       Refuse a higher service rate (default 10; 20 for finds of the
                              full check and deploy buffers, which show their own rate).
  --yes                       Do not ask before the token claim (needs --keypair). Leaves the rest
                              alone unless it is named below.
  --stake                     With --yes: withdraw deactivated stake too (3% fee).
  --finds                     With --yes: claim creator fees, extra SOL and empty app accounts too
                              (3-20% fee, shown per find). Works with --every 6h or longer.
  --buffers                   With --yes: close leftover program-deploy buffers too (20% fee).
  --save                      With --yes: withdraw deposits in Save too (3% fee).
  --kamino                    With --yes: withdraw deposits at Kamino without a loan too (3% fee).
  --trades                    With --yes: collect tokens from old trades on Serum and OpenBook v1
                              too (10% fee) and close the empty accounts (20% fee).
  --json                      One JSON result on stdout, progress on stderr.

More
  claim <code> --keypair <file>    Continue a claim started on solsaver.site.
  claim --min-net-sol <SOL>       Minimum after fees per transaction, also for stake, finds and buffers.
                                   Deposits and old trades pay out in tokens and are not included.
  claim --parallel <1-8>           Transactions in flight at once (default 4).
  claim --keypair <file> --yes --every 6h --min-net-sol 0.01
                                   Bots: claim automatically, again every 6 hours.
                                   Add --finds for creator fees and every other routine find.
  scan <address> --review          A private link to review the finds in a browser.
  scan <address> --quote --max-fee-percent 10 --min-net-lamports 1000000
  --service-wallet, --recipient-authorization    Pin the fee recipient yourself.
  --cluster devnet --authority-key <key>         For test labs.

The recipient and highest rate are checked against a signature from the authority key built into
this client (github.com/SAVER-Solana/solsaver-cli, cli/authority.mjs).
Exit codes: 0 done, 1 error, 2 accounts left, 3 still open, 4 refused by a security check.`;

/**
 * claim without a job code: scan the keypair's wallet, get a quote, then claim as usual.
 * @param {Record<string, any>} options
 * @param {{log: (line: string) => void, ask: (question: string) => Promise<string>, sdk?: any, run?: typeof claim}} io
 */
export async function claimWallet(options, {log, ask, sdk, run = claim, direct, fetcher}) {
  if (options.api || (options.cluster && options.cluster !== 'mainnet'))
    throw Error('Pass a --job code together with --api or --cluster.');
  if (!options.keypair)
    throw Error(
      'Pass your wallet keypair file: claim --keypair ~/.config/solana/id.json. Using Phantom or another wallet app? Claim at https://solsaver.site instead.'
    );
  const signer = await loadKeypair(String(options.keypair));
  const rpcUrl = String(options.rpc || process.env.SOLSAVER_RPC || 'https://api.mainnet-beta.solana.com');
  const execute = async (journal) => {
    const found = /** @type {{report?: any}} */ ({}),
      job = await findJob(signer.address, {
        maxFeeBps: feeCapBps(options['max-fee-percent'] ?? 10),
        minNetLamports: options['min-net-sol'] ? lamportsFromSol(String(options['min-net-sol'])) : 1n,
        log,
        sol,
        sdk,
        keep: found
      });
    let result;
    if (job) {
      // Private, so only on a terminal: enough to check or continue this claim after an interruption.
      if (process.stderr.isTTY && !options['dry-run'])
        process.stderr.write('Private claim code (valid 48 hours): ' + job + '\n');
      result = await run({...options, job, signer, ...(journal ? {journal, parallel: 1} : {})}, {log, ask});
      if (!options['dry-run'] && (exitCode(result) === EXIT_CODES.pending || result?.refused)) return result;
    }
    // Then the stake, with its own question and its own checks, whatever the token claim found.
    let stake = [],
      stakeError;
    const common = {
      log,
      ask,
      sol: (lamports) => sol(lamports),
      yes: options.yes === true,
      dryRun: options['dry-run'] === true,
      rpcUrl,
      journal,
      minNetLamports: options['min-net-sol'] ? lamportsFromSol(String(options['min-net-sol'])) : 1n,
      maxFeeBps: feeCapBps(options['max-fee-percent'] ?? 10),
      ...(options['service-wallet'] !== undefined
        ? {pinnedServiceWallet: String(options['service-wallet'])}
        : {}),
      ...(options['recipient-authorization']
        ? {authorizationBytes: await readFile(String(options['recipient-authorization']))}
        : {}),
      ...(fetcher ? {fetcher} : {}),
      ...(direct ? {direct} : {})
    };
    try {
      stake = await claimOthers(found.report, signer, {...common, stake: options.stake === true});
    } catch (error) {
      // Nothing claimed yet: the error stands as before. After a token claim it must not hide that
      // claim, so it is reported beside it, and a refused check still ends with its own exit code.
      if (!result) throw error;
      stakeError = /** @type {Error} */ (error);
      log('Stake step stopped: ' + stakeError.message);
    }
    const settled = stake.filter((/** @type {any} */ r) => r.state === 'settled').length;
    if (!result)
      result = settled
        ? {complete: true, wallet: signer.address}
        : {nothingToClaim: true, complete: true, wallet: signer.address};
    if (stake.length) result = {...result, stake};
    if (stakeError)
      result = {
        ...result,
        stakeError: stakeError.message,
        ...(stakeError instanceof VerifyError ? {refused: true} : {})
      };
    // Last, everything else: the full check. An automatic round leaves it out to stay fast unless the
    // owner asked for the finds, and a dry run, which signs nothing, leaves it out too: it starts
    // with a signed proof.
    if ((!options.auto || options.finds) && !options['dry-run'] && !stakeError && !stake.some((r) => r.state === 'pending')) {
      const full = /** @type {{report?: any}} */ ({}),
        others = await reportOthers(signer.address, signer, {
          log,
          sdk,
          interactive: process.stderr.isTTY === true && options.json !== true && !options.auto,
          keep: full
        });
      if (others) result = {...result, fullScan: others};
      const own = options['max-fee-percent'] === undefined ? 2000 : common.maxFeeBps;
      /** @type {any[]} */
      let finds = [];
      try {
        finds = await claimFinds(full.finds, signer, {
          ...common,
          finds: options.finds === true,
          // The rate is shown per find. A cap given on the command line still holds.
          maxFeeBps: own
        });
      } catch (error) {
        finds = /** @type {any} */ (error).rows ?? [];
        log('Claim of other finds stopped: ' + /** @type {Error} */ (error).message);
        result = {
          ...result,
          findError: /** @type {Error} */ (error).message,
          ...(error instanceof VerifyError ? {refused: true} : {})
        };
      }
      if (finds.length) {
        result = {...result, finds};
        if (finds.some((r) => r.state === 'settled') && result.nothingToClaim)
          result = {...result, nothingToClaim: undefined};
      }
      // After a refused check or with a transaction still open, nothing more is signed.
      if (result.findError || finds.some((r) => r.state === 'pending') || options.auto) return result;
      // Leftover deploy buffers show up only in that full check: their own question, their own checks.
      try {
        const buffers = await claimOthers(full.report, signer, {
          ...common,
          kind: 'buffer-close',
          stake: options.buffers === true,
          // The rate is shown and answered for by itself. A cap given on the command line still holds.
          maxFeeBps: own,
          ...(process.stderr.isTTY === true && options.json !== true
            ? {reviewLink: () => full.report.createReviewLink()}
            : {})
        });
        if (buffers.length) {
          const closed = buffers.some((/** @type {any} */ r) => r.state === 'settled');
          result = {...result, buffers};
          if (closed && result.nothingToClaim) result = {...result, nothingToClaim: undefined};
        }
      } catch (error) {
        // What was claimed before this step stands; a refused check keeps its own exit code.
        log('Buffer step stopped: ' + /** @type {Error} */ (error).message);
        result = {
          ...result,
          bufferError: /** @type {Error} */ (error).message,
          ...(error instanceof VerifyError ? {refused: true} : {})
        };
      }
      // Deposits and what is left in closed apps, from the same full check, one app at a time. Not after a refused
      // check or an open transaction.
      for (const app of DEPOSIT_APPS) {
        if (
          result.refused ||
          result.bufferError ||
          [result.buffers, ...DEPOSIT_APPS.map((a) => /** @type {any} */ (result)[a.result])].some((rows) => rows?.some((/** @type {any} */ r) => r.state === 'pending'))
        )
          break;
        /** @type {any[]} */
        let rows = [];
        try {
          rows = await claimDeposits(app, full.report, signer, {
            ...common,
            allowed: options[app.flag] === true,
            // Each rate is shown and answered for by itself. A cap given on the command line still holds.
            maxFeeBps: own
          });
        } catch (error) {
          rows = /** @type {any} */ (error).rows ?? [];
          log(app.step + ' step stopped: ' + /** @type {Error} */ (error).message);
          result = {
            ...result,
            [app.error]: /** @type {Error} */ (error).message,
            ...(error instanceof VerifyError ? {refused: true} : {})
          };
        }
        if (rows.length) {
          result = {...result, [app.result]: rows};
          if (rows.some((/** @type {any} */ r) => r.state === 'settled') && result.nothingToClaim)
            result = {...result, nothingToClaim: undefined};
        }
      }
    }
    return result;
  };
  return options.auto ? guardedRound(signer.address, rpcUrl, execute, fetcher) : execute(undefined);
}

// Private, local to one wallet and one host. Never persist a key, wire transaction or RPC URL.
// An interrupted write, stale lock or unreadable receipt blocks signing rather than starting over.
export async function guardedRound(
  wallet,
  rpcUrl,
  run,
  fetcher = fetch,
  dir = join(homedir(), '.solsaver', 'auto')
) {
  if (!validAddress(wallet)) throw new VerifyError('Invalid timer wallet.');
  mkdirSync(dir, {recursive: true, mode: 0o700});
  const file = join(dir, wallet + '.json'),
    lock = file + '.lock';
  try {
    mkdirSync(lock, {mode: 0o700});
  } catch {
    throw new VerifyError('Automatic wallet locked. Check the previous process before removing ' + lock);
  }
  const validPath = (path) =>
    typeof path === 'string' && /^\/api\/(bulk|scans)\/[a-f0-9]{48}\/plans\/[a-f0-9]{48}$/.test(path);
  const journal = {
    save(path, signature) {
      if (
        !validPath(path) ||
        typeof signature !== 'string' ||
        !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)
      )
        throw new VerifyError('Invalid pending receipt.');
      writeFileSync(file, JSON.stringify({path, signature}), {flag: 'wx', mode: 0o600, flush: true});
    },
    clear() {
      unlinkSync(file);
    }
  };
  try {
    if (existsSync(file)) {
      const {path, signature} = JSON.parse(readFileSync(file, 'utf8'));
      if (
        !validPath(path) ||
        typeof signature !== 'string' ||
        !/^[1-9A-HJ-NP-Za-km-z]{64,88}$/.test(signature)
      )
        throw new VerifyError('Invalid pending receipt. Check ' + file);
      const receipt = await api('https://solsaver.site', fetcher)(path + '/status');
      if (
        receipt.signature !== signature ||
        receipt.status !== 'finalized' ||
        receipt.settlement?.matched !== true
      )
        throw new VerifyError('Previous receipt unresolved. Check signature ' + signature);
      const rpc = jsonRpc(rpcUrl, fetcher);
      if ((await rpc('getGenesisHash', [])) !== GENESIS.mainnet) throw new VerifyError('Wrong network.');
      const status = (await rpc('getSignatureStatuses', [[signature], {searchTransactionHistory: true}]))
        ?.value?.[0];
      if (status?.confirmationStatus !== 'finalized' || status.err !== null)
        throw new VerifyError('Independent finality pending for ' + signature);
      journal.clear();
    }
    return await run(journal);
  } finally {
    const outstanding = existsSync(file);
    rmdirSync(lock);
    if (outstanding)
      throw new VerifyError('Automatic claims stopped. Re-run to reconcile the private receipt in ' + file);
  }
}

/**
 * Automatic cleanup for a bot's own wallet: claim now, then again every interval, whenever the
 * estimate clears --min-net-sol. Every round runs the same checked claim; a failed check stops it.
 * @param {Record<string, any>} options
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, run?: typeof claimWallet, sleep?: (ms: number) => Promise<void>, rounds?: number}} io
 */
export async function autoClaim(
  options,
  {log, ask, run = claimWallet, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), rounds = Infinity}
) {
  if (options.job) throw Error('--every claims the keypair wallet; leave out --job.');
  if (!options.yes || options['dry-run'])
    throw Error(
      'Automatic claims sign without asking: add --yes after one manual claim, or run a --dry-run first without --every.'
    );
  const every = intervalMs(String(options.every));
  log(
    'Automatic claims every ' +
      options.every +
      '. Each transaction is still checked and simulated before signing. Stop with Ctrl+C.'
  );
  for (let round = 1; round <= rounds; round++) {
    const {every: _every, ...once} = options;
    try {
      const result = await run({...once, auto: true}, {log, ask});
      // A refused check in the stake step after a token claim comes back in the result: it stops
      // the timer exactly like one thrown before anything was claimed.
      if (result?.refused) throw new VerifyError(result.stakeError ?? result.findError);
      if (exitCode(result) === EXIT_CODES.pending) {
        log('Automatic claims stopped. Reconcile outstanding transactions before continuing.');
        return EXIT_CODES.pending;
      }
      if (!result?.nothingToClaim) {
        const code = exitCode(result);
        log('Round ' + round + ' finished with exit code ' + code + '.');
      }
    } catch (error) {
      // A batch under your own minimum was not signed. That is a limit, not a failed check: what is
      // left waits for a later round.
      if (/** @type {any} */ (error)?.code === 'BATCH_BELOW_MINIMUM') {
        log('Round ' + round + ' done: the next transaction is below --min-net-sol, so it was left for later.');
        // A failed security check is never retried on a timer.
      } else if (error instanceof VerifyError) throw error;
      else log('Round ' + round + ' skipped: ' + /** @type {Error} */ (error).message);
    }
    if (round < rounds) {
      log('Next check in ' + options.every + '.');
      // Node reduces delays above the signed 32-bit limit to one millisecond.
      const maxDelay = 2_147_483_647;
      for (let remaining = every; remaining > 0; remaining -= maxDelay)
        await sleep(Math.min(remaining, maxDelay));
    }
  }
  return EXIT_CODES.done;
}

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === 'operator') {
    const {command} = await import('solsaver-sdk/operator/cli');
    await command(argv.slice(1));
    return process.exitCode ?? 0;
  }
  if (['--version', '-v', 'version'].includes(argv[0])) {
    console.log(VERSION);
    return EXIT_CODES.done;
  }
  if (!argv.length || argv.some((a) => a === '--help' || a === '-h') || argv[0] === 'help') {
    console.log(HELP);
    return EXIT_CODES.done;
  }
  if (!['claim', 'status', 'scan', 'modules'].includes(argv[0]))
    throw Error(
      validAddress(argv[0])
        ? 'Did you mean: scan ' + argv[0]
        : 'Unknown command. Use scan, claim, status or modules. Run --help to see how.'
    );
  const {command, options} = parseArgs(argv);
  if (command === 'modules') {
    if (Object.keys(options).some((k) => k !== 'json')) throw Error('Use modules [--json].');
    const {expectedModules} = await import('solsaver-sdk');
    console.log(options.json ? JSON.stringify(expectedModules) : expectedModules.join('\n'));
    return 0;
  }
  if (command === 'scan') {
    const {runScan} = await import('./scan.mjs');
    return runScan(options);
  }
  if (options.job ? !/^[a-f0-9]{48}$/.test(String(options.job)) : command === 'status')
    throw Error('Pass a valid --job code: 48 characters from solsaver.site or an earlier claim.');
  const json = options.json === true,
    log = json ? (/** @type {string} */ line) => console.error(line) : console.log;
  if (options.every)
    return autoClaim(options, {
      log,
      ask: (question) => askLine(question, json ? process.stderr : process.stdout)
    });
  let result;
  if (command === 'status') {
    result = await api(String(options.api || 'https://solsaver.site').replace(/\/$/, ''))(
      '/api/bulk/' + options.job
    );
    if (!json) for (const line of finalReport(result)) console.error(line);
  } else
    result = await (options.job ? claim : claimWallet)(options, {
      log,
      ask: (question) => askLine(question, json ? process.stderr : process.stdout)
    });
  const code = exitCode(result);
  if (json || command === 'status')
    console.log(JSON.stringify({...result, exitCode: code}, null, json ? 0 : 2));
  return code;
}

if (process.argv[1] && /solsaver(-cli)?\.(m?js|cjs)$/.test(process.argv[1]))
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      const code = error instanceof VerifyError ? EXIT_CODES.refused : EXIT_CODES.error;
      if (process.argv.includes('--json'))
        console.log(JSON.stringify({exitCode: code, error: error.message}));
      console.error(
        error instanceof VerifyError
          ? 'Verification stopped. Check job status before retrying: ' + error.message
          : 'Error: ' + error.message
      );
      process.exitCode = code;
    });
