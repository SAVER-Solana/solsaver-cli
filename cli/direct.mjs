// @ts-check
// After the token claim: SOL outside token accounts that this client checks on its own before
// signing: deactivated stake, the finds of the full check (creator fees, excess SOL, empty app
// accounts and more), leftover program-deploy buffers and deposits in Save (formerly Solend), each
// after its own question. The fee recipient and the highest
// rate come from the authorization signed by the key built into this client, never from the
// server's word.
import {BULK_AUTHORITY_KEYS} from './authority.mjs';
import {verifyRecipientAuthorization} from './recipient-authorization.mjs';
import {getTransactionDecoder} from '@solana/kit';
import {encodeBase58, VerifyError} from './verify.mjs';

const short = (/** @type {string} */ a) => a.slice(0, 4) + '…' + a.slice(-4);

/** What the client says about each kind. The rate cap is the SDK's own, per kind. */
const KINDS = {
  'stake-withdraw': {
    title: 'Deactivated stake',
    one: 'stake account',
    many: 'stake accounts',
    row: 'Stake ',
    action: 'withdraw',
    done: 'withdrawn',
    left: 'Stake left as it is',
    refused: 'Stake withdrawal',
    flag: '--stake',
    bps: 300
  },
  'buffer-close': {
    title: 'Leftover program-deploy buffers',
    one: 'buffer',
    many: 'buffers',
    row: 'Buffer ',
    action: 'close',
    done: 'closed',
    left: 'Buffers left as they are',
    refused: 'Buffer close',
    flag: '--buffers',
    bps: 2000
  }
};

/** One line per account. @param {any} row @param {(lamports: bigint) => string} sol */
export function stakeLine(row, sol) {
  const words = KINDS[/** @type {keyof typeof KINDS} */ (row.kind)] ?? KINDS['stake-withdraw'],
    at = words.row + short(row.account);
  if (row.state === 'settled')
    return '  ' + at + ' · +' + sol(BigInt(row.netLamports)) + ' · ' + row.signature;
  if (row.state === 'pending')
    return '  ' + at + ' · signed, outcome pending. Check the signature before retrying: ' + row.signature;
  if (row.state === 'failed')
    return '  ' + at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  // Skipped: checked and not signed. Say why, since the next step depends on it.
  if (row.reason === 'BELOW_MINIMUM') return '  ' + at + ' · below --min-net-sol after fees. Not signed.';
  if (row.reason === 'REVIEW_ON_SITE')
    return '  ' + at + ' · another stake authority or a lockup: withdraw it at https://solsaver.site.';
  if (row.reason === 'RECENT_BUFFER')
    return '  ' + at + ' · used in the last 7 days, so a deploy may still need it. Left as it is.';
  if (row.reason === 'BUFFER_AGE_UNKNOWN')
    return (
      '  ' +
      at +
      ' · your RPC has no history for it, so its age is unknown. Left as it is; try another --rpc.'
    );
  if (row.reason === 'ACCOUNT_CHANGED') return '  ' + at + ' · changed after the scan and was left as it is.';
  if (row.reason === 'PLAN_EXPIRED')
    return '  ' + at + ' · the check took too long, nothing was signed. Run the same command again.';
  return (
    '  ' +
    at +
    ' · not ' +
    words.done +
    ' (' +
    row.reason +
    '), nothing was signed. Run the same command again.'
  );
}

/** A failed check in words, with its own exit code; any other error stays as it is.
 * @param {any} error @param {string} what @param {readonly string[]} securityCodes */
function refusal(error, what, securityCodes) {
  const code = /** @type {Error} */ (error).message;
  if (code === 'STEP_REPORT_FAILED') {
    const last = error.rows?.at(-1);
    return new VerifyError(what + ' reporting stopped. Check the last outcome before retrying. ' +
      (last?.state || 'unknown') + (last?.signature ? ' ' + last.signature : ''));
  }
  const signature = error.signature;
  if (signature)
    return new VerifyError(
      what +
        ' ' +
        signature +
        ' could not be reconciled (' +
        code +
        '). Stop here and contact support@solsaver.site with this signature.'
    );
  if (securityCodes.includes(code) || ['WRONG_KEYPAIR', 'WRONG_CHAIN', 'SCAN_REQUIRED'].includes(code))
    return new VerifyError(what + ' refused (' + code + '). That transaction was not signed.');
  return error;
}

/** The signed fee recipient and highest rate. @param {any} io */
async function authorizeRecipient({fetcher, authorityKeys, pinnedServiceWallet, authorizationBytes}) {
  // The same recipient rules as the token claim: a local authorization file or --service-wallet
  // given on the command line must agree with the signed authorization.
  let verified;
  const raw = authorizationBytes
    ? Buffer.from(authorizationBytes).toString('utf8')
    : String(
        (
          await (
            await fetcher('https://solsaver.site/api/bulk-authorization?cluster=mainnet', {
              redirect: 'error',
              signal: AbortSignal.timeout(15000)
            })
          )
            .json()
            .catch(() => ({}))
        )?.authorization ?? ''
      );
  try {
    verified = verifyRecipientAuthorization(Buffer.from(raw, 'utf8'), authorityKeys.mainnet, {
      cluster: 'mainnet'
    });
  } catch (error) {
    throw new VerifyError(/** @type {Error} */ (error).message);
  }
  if (pinnedServiceWallet !== undefined && pinnedServiceWallet !== verified.serviceWallet)
    throw new VerifyError('The service wallet does not match the signed recipient authorization.');
  return verified;
}

/**
 * Offers one kind of account and claims it after a yes. The caller names the kind; stake is the default.
 * @param {any} report the SDK scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol: (lamports: bigint) => string,
 *   minNetLamports?: bigint, journal?: any, kind?: 'stake-withdraw' | 'buffer-close', yes?: boolean, stake?: boolean, dryRun?: boolean, rpcUrl: string, maxFeeBps: number, fetcher?: typeof fetch, direct?: any,
 *   authorityKeys?: {mainnet?: string}, pinnedServiceWallet?: string, authorizationBytes?: Buffer,
 *   reviewLink?: () => Promise<{url: string} | null>}} io
 */
export async function claimOthers(
  report,
  signer,
  {
    log,
    ask,
    sol,
    kind = 'stake-withdraw',
    yes,
    stake,
    dryRun,
    rpcUrl,
    maxFeeBps,
    minNetLamports = 1n,
    journal,
    fetcher = fetch,
    direct,
    authorityKeys = BULK_AUTHORITY_KEYS,
    pinnedServiceWallet,
    authorizationBytes,
    reviewLink
  }
) {
  const words = KINDS[kind],
    claims = (report?.claims || []).filter((/** @type {any} */ c) => c.kind === kind);
  if (!claims.length) return [];
  // Stake reads as one amount; buffers are counted one by one.
  const many = kind !== 'stake-withdraw' && claims.length > 1,
    them = many ? 'them' : 'it';
  const {claimDirect, SECURITY_CODES, DIRECT_KINDS} = direct ?? (await import('solsaver-sdk/direct'));
  // The highest rate the SDK accepts for this kind; the server's plan must not exceed it.
  const bps = BigInt(DIRECT_KINDS?.[kind] ?? words.bps),
    total = claims.reduce((/** @type {bigint} */ n, /** @type {any} */ c) => n + BigInt(c.lamports), 0n),
    fee = claims.reduce(
      (/** @type {bigint} */ n, /** @type {any} */ c) => n + (BigInt(c.lamports) * bps) / 10000n,
      0n
    );
  log('');
  log(
    words.title +
      ': ' +
      sol(total) +
      ' in ' +
      claims.length +
      ' ' +
      (claims.length === 1 ? words.one : words.many) +
      '. Service fee ' +
      Number(bps) / 100 +
      '% (about ' +
      sol(fee) +
      '), about ' +
      sol(total - fee) +
      ' to this wallet before network fees. One checked transaction per account.'
  );
  if (BigInt(maxFeeBps) < bps) {
    log(
      kind === 'stake-withdraw'
        ? 'That fee is above your --max-fee-percent, so the stake was left as it is.'
        : 'That fee is above your --max-fee-percent. ' + words.left + '.'
    );
    return [];
  }
  if (dryRun) {
    log(
      'Dry run: ' +
        (kind === 'stake-withdraw' ? 'the stake' : many ? 'the buffers' : 'the buffer') +
        (many ? ' were' : ' was') +
        ' not ' +
        words.done +
        '.'
    );
    return [];
  }
  const authorize = () =>
    authorizeRecipient({fetcher, authorityKeys, pinnedServiceWallet, authorizationBytes});
  let authorization;
  // --yes answers for the token claim. These accounts often hold far more, so an unattended run
  // touches them only when the owner named them.
  if (yes && !stake) {
    log(
      words.left +
        ': --yes covers token accounts only. Add ' +
        words.flag +
        ' to ' +
        words.action +
        ' ' +
        them +
        ' too.'
    );
    return [];
  }
  if (kind === 'buffer-close') {
    // The signed authorization caps every rate this client accepts. Below this rate nothing can be
    // signed here, so say it before asking and show where it can be done.
    authorization = await authorize();
    if (BigInt(authorization.maxFeeBps) < bps) {
      const link = await reviewLink?.().catch(() => null);
      log(
        words.left +
          ': this client may not sign at that rate yet. Close them with a wallet app' +
          (link ? ' (private link, one time): ' + link.url : ' at https://solsaver.site.')
      );
      // Still there: listed as skipped, so the exit code says so (2) to a script.
      return claims.map((/** @type {any} */ c) => ({
        kind,
        account: c.account,
        state: 'skipped',
        reason: 'RATE_NOT_AUTHORIZED'
      }));
    }
    log(
      'Closing a buffer is permanent and ends any deploy that still uses it. Buffers used in the last 7 days are skipped.'
    );
  }
  if (
    !yes &&
    (await ask('Type CLAIM to ' + words.action + ' ' + them + ', or press Enter to skip: ')).trim() !==
      'CLAIM'
  ) {
    log(words.left + '.');
    return [];
  }
  authorization ??= await authorize();
  try {
    const policy = directPolicy(signer, rpcUrl, fetcher, minNetLamports, journal);
    return await claimDirect({
      report,
      signer: policy.signer,
      kinds: [kind],
      rpc: rpcUrl,
      serviceWallet: authorization.serviceWallet,
      maxFeeBps: Math.min(maxFeeBps, authorization.maxFeeBps),
      fetcher: policy.fetcher,
      onStep: (/** @type {any} */ row) => {
        policy.finish(row);
        log(stakeLine(row, sol));
      }
    });
  } catch (error) {
    throw refusal(error, words.refused, SECURITY_CODES);
  }
}

/** The finds of the full check that are collected together after one question. Nothing in use ends. */
const FINDS = {
  'pump-creator': 'Pump.fun creator fees',
  'launch-sol': 'LaunchLab creator fees',
  'dbc-surplus': 'Meteora creator surplus',
  'stake-excess': 'Extra SOL on active stake',
  'mint-excess': 'Extra SOL on a token mint',
  'marinade-claim': 'Unstaked SOL at Marinade',
  'openorders-close': 'Empty Serum or OpenBook account',
  'marginfi-close': 'Empty marginfi account',
  'mango-close': 'Empty Mango account',
  'kamino-farm-close': 'Empty Kamino farm account',
  'jupiter-dca-close': 'Finished Jupiter DCA order',
  'jito-claim-close': 'Expired Jito tip claim',
  'pump-volume-close': 'Pump.fun trading account',
  'lut-close': 'Deactivated lookup table'
};
/** Finds that end something: each kind is explained and asked about by itself, never with --yes. */
const ENDING = {
  'wsol-unwrap': {
    title: 'Wrapped SOL',
    note: 'This turns wrapped SOL into plain SOL and closes the account. Keep it if a bot trades from it.'
  },
  nonce: {
    title: 'Nonce account',
    note: 'This closes the nonce account. Transactions signed earlier with its nonce stop working.'
  },
  'vote-withdraw': {
    title: 'Vote account of a retired validator',
    note: 'This closes the vote account for good. Only do it when the validator is retired.'
  },
  'candy-withdraw': {
    title: 'Candy Machine',
    note: 'This deletes the Candy Machine and ends its minting.'
  },
  'me-escrow-withdraw': {
    title: 'Magic Eden bidding wallet',
    note: 'This takes out the SOL. Open Magic Eden offers that use it end.'
  }
};
/** Every find this client can claim from a full report. @param {any} report */
export function findsOf(report) {
  return (report?.claims || []).filter(
    (/** @type {any} */ c) => Object.hasOwn(FINDS, c.kind) || Object.hasOwn(ENDING, c.kind)
  );
}

/** One line per find. @param {any} row @param {(lamports: bigint) => string} sol */
export function findLine(row, sol) {
  const title = /** @type {any} */ (FINDS)[row.kind] ?? /** @type {any} */ (ENDING)[row.kind]?.title ?? row.kind,
    at = '  ' + title + ' ' + short(row.account);
  if (row.state === 'settled') return at + ' · +' + sol(BigInt(row.netLamports)) + ' · ' + row.signature;
  if (row.state === 'pending')
    return at + ' · signed, outcome pending. Check the signature before retrying: ' + row.signature;
  if (row.state === 'failed') return at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  if (row.reason === 'BELOW_MINIMUM') return at + ' · below --min-net-sol after fees. Not signed.';
  if (row.reason === 'REVIEW_ON_SITE')
    return at + ' · this client cannot check it in its current state. Not signed. Claim it at https://solsaver.site.';
  if (row.reason === 'CLAIM_REFUSED')
    return at + " · the app's own program refuses it right now. Nothing was signed. Try again later.";
  if (['ACCOUNT_CHANGED', 'AMOUNT_CHANGED'].includes(row.reason))
    return at + ' · changed while it was checked. Nothing was signed. Run the same command again.';
  if (row.reason === 'PLAN_EXPIRED')
    return at + ' · the check took too long, nothing was signed. Run the same command again.';
  // A sentence from the site, for example that wrapped SOL has to be unwrapped first.
  return at + ' · not claimed: ' + String(row.reason).replace(/\.$/, '') + '. Nothing was signed.';
}

/**
 * Offers every find of the full check this client can claim. Those that end nothing are collected
 * after one question; the others are asked about kind by kind.
 * @param {any} report the full SDK scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol: (lamports: bigint) => string,
 *   yes?: boolean, finds?: boolean, rpcUrl: string, maxFeeBps: number, minNetLamports?: bigint, journal?: any,
 *   fetcher?: typeof fetch, direct?: any, authorityKeys?: {mainnet?: string}, pinnedServiceWallet?: string,
 *   authorizationBytes?: Buffer}} io
 */
export async function claimFinds(
  report,
  signer,
  {
    log,
    ask,
    sol,
    yes,
    finds,
    rpcUrl,
    maxFeeBps,
    minNetLamports = 1n,
    journal,
    fetcher = fetch,
    direct,
    authorityKeys = BULK_AUTHORITY_KEYS,
    pinnedServiceWallet,
    authorizationBytes
  }
) {
  const all = findsOf(report);
  if (!all.length) return [];
  const {claimDirect, SECURITY_CODES, DIRECT_KINDS} = direct ?? (await import('solsaver-sdk/direct'));
  /** @type {any} */
  let authorization;
  /** @type {any[]} */
  const rows = [];
  // Wrapped SOL first: PumpSwap creator fees arrive through the same account address.
  const groups = [
    {kinds: ['wsol-unwrap']},
    {kinds: Object.keys(FINDS)},
    ...Object.keys(ENDING)
      .filter((kind) => kind !== 'wsol-unwrap')
      .map((kind) => ({kinds: [kind]}))
  ];
  for (const {kinds} of groups) {
    const ending = /** @type {any} */ (ENDING)[kinds[0]];
    const rate = (/** @type {any} */ c) => BigInt(DIRECT_KINDS[c.kind]),
      cost = (/** @type {any} */ c) => (c.lamports * rate(c)) / 10000n,
      found = all.filter((/** @type {any} */ c) => kinds.includes(c.kind)),
      claims = found.filter((/** @type {any} */ c) => rate(c) <= BigInt(maxFeeBps));
    if (!found.length) continue;
    log('');
    log(ending ? ending.title + ':' : 'Also found in the full check:');
    for (const c of found)
      log(
        '  ' +
          (ending?.title ?? /** @type {any} */ (FINDS)[c.kind]) +
          ' ' +
          short(c.account) +
          ' · ' +
          sol(c.lamports) +
          ' · fee ' +
          Number(rate(c)) / 100 +
          '% · about ' +
          sol(c.lamports - cost(c)) +
          ' to you' +
          (claims.includes(c) ? '' : ' · above your --max-fee-percent, left as it is')
      );
    if (!claims.length) continue;
    if (claims.length > 1)
      log(
        'Together about ' +
          sol(claims.reduce((/** @type {bigint} */ n, /** @type {any} */ c) => n + c.lamports - cost(c), 0n)) +
          ' to this wallet before network fees. One checked transaction each.'
      );
    if (ending) log(ending.note);
    const them = claims.length > 1 ? 'them' : 'it';
    if (yes && (ending || !finds)) {
      log(
        'Left as ' +
          (claims.length > 1 ? 'they are' : 'it is') +
          ': ' +
          (ending
            ? '--yes never answers this one. Run the command without --yes to decide.'
            : '--yes covers token accounts only. Add --finds to claim ' + them + ' too.')
      );
      continue;
    }
    if (!yes && (await ask('Type CLAIM to claim ' + them + ', or press Enter to skip: ')).trim() !== 'CLAIM') {
      log('Left as ' + (claims.length > 1 ? 'they are.' : 'it is.'));
      continue;
    }
    authorization ??= await authorizeRecipient({
      fetcher,
      authorityKeys,
      pinnedServiceWallet,
      authorizationBytes
    });
    // The signed authorization caps every rate this client accepts.
    const signable = claims.filter((/** @type {any} */ c) => rate(c) <= BigInt(authorization.maxFeeBps));
    if (signable.length < claims.length)
      log('This client may not sign at that rate yet. Claim the rest at https://solsaver.site.');
    if (!signable.length) continue;
    try {
      const policy = directPolicy(signer, rpcUrl, fetcher, minNetLamports, journal);
      await claimDirect({
        report,
        signer: policy.signer,
        kinds: [...new Set(signable.map((/** @type {any} */ c) => c.kind))],
        rpc: rpcUrl,
        serviceWallet: authorization.serviceWallet,
        maxFeeBps: Math.min(maxFeeBps, authorization.maxFeeBps),
        fetcher: policy.fetcher,
        onStep: (/** @type {any} */ row) => {
          policy.finish(row);
          rows.push(row);
          log(findLine(row, sol));
        }
      });
    } catch (error) {
      // What this step already claimed stays in the result.
      throw Object.assign(refusal(error, 'Claim', SECURITY_CODES), {rows});
    }
    // An open transaction is settled before anything else is signed.
    if (rows.some((row) => row.state === 'pending')) break;
  }
  return rows;
}

const SYMBOLS = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JitoSOL'
};
/** An exact token amount without floating point. @param {bigint} raw @param {number} decimals @param {string} mint */
export function tokenAmount(raw, decimals, mint) {
  const unit = 10n ** BigInt(decimals),
    rest = String(raw % unit)
      .padStart(decimals, '0')
      .replace(/0+$/, '');
  return raw / unit + (decimals && rest ? '.' + rest : '') + ' ' + (SYMBOLS[mint] ?? 'token ' + short(mint));
}
/** The most SOL one withdrawal may cost: up to two new token accounts and the network fee. */
const SAVE_SOL_LIMIT = 6_100_000n;

/** One line per deposit. @param {any} row @param {(lamports: bigint) => string} sol */
export function saveLine(row, sol) {
  const at = '  Save deposit ' + short(row.account);
  if (row.state === 'settled')
    return (
      at +
      ' · +' +
      tokenAmount(BigInt(row.netRaw), row.decimals, row.mint) +
      (row.partial ? ' (the free part; the rest is lent out and stays in Save)' : '') +
      (row.depositLamports ? ' · ' + sol(BigInt(row.depositLamports)) + ' paid for new token accounts' : '') +
      ' · ' +
      row.signature
    );
  if (row.state === 'pending')
    return at + ' · signed, outcome pending. Check the signature before retrying: ' + row.signature;
  if (row.state === 'failed') return at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  if (row.reason === 'ACCOUNT_CHANGED')
    return at + ' · changed while it was checked. Nothing was signed. Run the same command again.';
  if (row.reason === 'SAVE_UNAVAILABLE')
    return at + ' · Save cannot pay it out right now. Nothing was signed. Try again later.';
  return at + ' · not withdrawn (' + row.reason + '), nothing was signed. Run the same command again.';
}

/**
 * Offers the wallet's deposits in Save and withdraws them after a yes. Each deposit is one checked
 * transaction, paid out in its own token.
 * @param {any} report the full SDK scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol?: (lamports: bigint) => string,
 *   yes?: boolean, save?: boolean, dryRun?: boolean, rpcUrl: string, maxFeeBps: number, fetcher?: typeof fetch,
 *   direct?: any, authorityKeys?: {mainnet?: string}, pinnedServiceWallet?: string, authorizationBytes?: Buffer}} io
 */
export async function claimSaveDeposits(
  report,
  signer,
  {
    log,
    ask,
    sol = (n) => tokenAmount(n, 9, 'So11111111111111111111111111111111111111112'),
    yes,
    save,
    dryRun,
    rpcUrl,
    maxFeeBps,
    fetcher = fetch,
    direct,
    authorityKeys = BULK_AUTHORITY_KEYS,
    pinnedServiceWallet,
    authorizationBytes
  }
) {
  const deposits = report?.saveDeposits || [];
  if (!deposits.length) return [];
  const {claimDirect, SECURITY_CODES, DIRECT_KINDS} = direct ?? (await import('solsaver-sdk/direct')),
    bps = BigInt(DIRECT_KINDS['save-withdraw']),
    them = deposits.length > 1 ? 'them' : 'it',
    left = 'Save deposits left as they are';
  log('');
  log(
    'Deposits in Save (formerly Solend), which is closing. Its website goes offline on 1 March 2027. Estimates:'
  );
  for (const d of deposits) {
    const fee = (d.estimatedRaw * bps) / 10000n,
      text = (/** @type {bigint} */ n) => tokenAmount(n, d.decimals, d.mint);
    log(
      '  ' +
        text(d.estimatedRaw) +
        ' · service fee ' +
        text(fee) +
        ' · you receive about ' +
        text(d.estimatedRaw - fee) +
        (d.limited ? ' · part of it is lent out and may be paid later' : '')
    );
  }
  log(
    'Service fee ' +
      Number(bps) / 100 +
      '%, taken from what is paid out. Network fees and any new token account are paid in SOL. One checked transaction per deposit.'
  );
  if (deposits.some((/** @type {any} */ d) => SYMBOLS[d.mint] === 'SOL'))
    log('A SOL deposit arrives as wrapped SOL (WSOL). Unwrap it at https://solsaver.site at no charge.');
  if (BigInt(maxFeeBps) < bps) {
    log('That fee is above your --max-fee-percent. ' + left + '.');
    return [];
  }
  if (dryRun) {
    log('Dry run: nothing was withdrawn from Save.');
    return [];
  }
  if (yes && !save) {
    log(left + ': --yes covers token accounts only. Add --save to withdraw ' + them + ' too.');
    return [];
  }
  if (!yes && (await ask('Type CLAIM to withdraw ' + them + ', or press Enter to skip: ')).trim() !== 'CLAIM') {
    log(left + '.');
    return [];
  }
  const authorization = await authorizeRecipient({
    fetcher,
    authorityKeys,
    pinnedServiceWallet,
    authorizationBytes
  });
  try {
    const policy = directPolicy(signer, rpcUrl, fetcher, -SAVE_SOL_LIMIT, undefined);
    return await claimDirect({
      report,
      signer: policy.signer,
      kinds: ['save-withdraw'],
      rpc: rpcUrl,
      serviceWallet: authorization.serviceWallet,
      maxFeeBps: Math.min(maxFeeBps, authorization.maxFeeBps),
      fetcher: policy.fetcher,
      onStep: (/** @type {any} */ row) => log(saveLine(row, sol))
    });
  } catch (error) {
    throw refusal(error, 'Save withdrawal', SECURITY_CODES);
  }
}

// SDK 0.19.0 validates the exact wallet delta in its final simulation, but has no
// beforeSign hook. Bind that same delta to the message, never to the scan estimate.
// A changed RPC sequence or different message cannot pass this local policy.
/** @param {any} signer @param {string} rpcUrl @param {typeof fetch} fetcher
 * @param {bigint} minimum @param {any} journal */
export function directPolicy(signer, rpcUrl, fetcher, minimum, journal) {
  let before,
    approved,
    signature,
    pending = false;
  return {
    fetcher: async (url, init) => {
      if (url !== rpcUrl) {
        if (journal && String(url).endsWith('/submit')) {
          if (!signature || pending) throw new VerifyError('Missing local authorization.');
          pending = true;
          if (!String(url).startsWith('https://solsaver.site/api/scans/'))
            throw Error('Unexpected submit endpoint.');
          journal.save(String(url).slice('https://solsaver.site'.length, -7), signature);
        }
        return fetcher(url, init);
      }
      const {method, params} = JSON.parse(init.body);
      const response = await fetcher(url, init);
      if (method === 'getMultipleAccounts') {
        approved = before = undefined;
        if (params[0][0] === signer.address)
          before = (await response.clone().json()).result?.value?.[0]?.lamports;
      }
      if (method === 'simulateTransaction') {
        approved = undefined;
        const sim = (await response.clone().json()).result?.value;
        const after = sim?.accounts?.[0]?.lamports;
        if (
          sim?.err === null &&
          params[1]?.accounts?.addresses?.[0] === signer.address &&
          Number.isSafeInteger(before) &&
          Number.isSafeInteger(after)
        ) {
          approved = {
            bytes: Buffer.from(getTransactionDecoder().decode(Buffer.from(params[0], 'base64')).messageBytes),
            net: BigInt(after) - BigInt(before)
          };
        }
        before = undefined;
      }
      return response;
    },
    signer: {
      address: signer.address,
      async signTransactions(txs) {
        const checked = approved;
        approved = signature = undefined;
        if (pending || txs.length !== 1 || !checked || !checked.bytes.equals(txs[0].messageBytes))
          throw Error('SIMULATION_MISMATCH');
        if (checked.net < minimum) throw Error('BELOW_MINIMUM');
        const result = await signer.signTransactions(txs);
        signature = encodeBase58(result[0][signer.address]);
        return result;
      }
    },
    finish(row) {
      if (pending && row.state === 'settled' && row.signature === signature) {
        journal.clear();
        pending = false;
      }
    }
  };
}
