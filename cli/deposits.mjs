// @ts-check
// Claims that pay out in tokens: deposits in lending apps, and what this wallet left in apps that closed. Each app has one entry in
// DEPOSIT_APPS with its words, its flag and its kinds; the steps are the same for all of them. The fee
// recipient and the highest rate come from the authorization signed by the key built into this
// client, and the SDK rebuilds and checks every transaction before it is signed.
import {BULK_AUTHORITY_KEYS} from './authority.mjs';
import {authorizeRecipient, directPolicy, findLine, refusal} from './direct.mjs';

const short = (/** @type {string} */ a) => a.slice(0, 4) + '…' + a.slice(-4);
const SYMBOLS = {
  So11111111111111111111111111111111111111112: 'SOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
  mSoLzYCxHdYgdzU16g5QSh3i5K3z3KZK7ytfqcJm7So: 'mSOL',
  J1toso1uCk3RLmjorhTtrVwY9HJ7X8V9yYac6Y7kGCPn: 'JitoSOL',
  '2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo': 'PYUSD',
  USDSwr9ApdHk5bvJKMjzff41FfuX8bSxdKcR81vTwcA: 'USDS',
  '2u1tszSeqZ3qBWF3uNGPFc8TzMk2tdiwknnRMWGWjGWH': 'USDG',
  jupSoLaHXQiZZTSfEWMTRRgpnyFm8f6sZdosWBjx93v: 'JupSOL'
};
/** An exact token amount without floating point. @param {bigint} raw @param {number} decimals @param {string} mint */
export function tokenAmount(raw, decimals, mint) {
  const unit = 10n ** BigInt(decimals),
    rest = String(raw % unit)
      .padStart(decimals, '0')
      .replace(/0+$/, '');
  return raw / unit + (decimals && rest ? '.' + rest : '') + ' ' + (SYMBOLS[mint] ?? 'token ' + short(mint));
}
/** What one deposit holds. Save has one token per deposit, an order-book account up to two. */
const assetsOf = (/** @type {any} */ row) => row.assets ?? [row];
const amounts = (/** @type {any} */ row, /** @type {(asset: any) => bigint} */ of) =>
  assetsOf(row)
    .map((/** @type {any} */ asset) => tokenAmount(of(asset), asset.decimals, asset.mint))
    .join(' + ');
const estimated = (/** @type {any} */ asset) => asset.estimatedRaw;

/**
 * @typedef {{
 *   result: 'save' | 'kamino' | 'deposits', error: 'saveError' | 'kaminoError' | 'depositError', flag: 'save' | 'kamino' | 'trades',
 *   kind: string, then?: string, title: string, row: string, scan: (d: any) => string,
 *   about: (d: any) => string, left: string, noun: string, refused: string, app: string, place: string, step: string
 * }} DepositApp
 */
/** @type {readonly DepositApp[]} */
export const DEPOSIT_APPS = Object.freeze([
  {
    result: 'save',
    error: 'saveError',
    flag: 'save',
    kind: 'save-withdraw',
    title:
      'Deposits in Save (formerly Solend), which is closing. Its website goes offline on 1 March 2027. Estimates:',
    row: 'Save deposit ',
    scan: () => 'Deposit in Save (closing, its website goes offline on 1 March 2027)',
    about: (d) => (d.limited ? ' · part of it is lent out and may be paid later' : ''),
    left: 'Save deposits left as they are',
    noun: 'deposit',
    refused: 'Save withdrawal',
    app: 'Save',
    place: 'Save',
    step: 'Save'
  },
  {
    result: 'kamino',
    error: 'kaminoError',
    flag: 'kamino',
    kind: 'kamino-withdraw',
    title: 'Deposits at Kamino without a loan. Kamino is open, and a deposit earns until you withdraw it. Estimates:',
    row: 'Kamino deposit ',
    scan: () => 'Deposit at Kamino',
    about: (d) => (d.limited ? ' · part of it is lent out and may be paid later' : ''),
    left: 'Kamino deposits left as they are',
    noun: 'deposit',
    refused: 'Kamino withdrawal',
    app: 'Kamino',
    place: 'Kamino',
    step: 'Kamino'
  },
  {
    result: 'deposits',
    error: 'depositError',
    flag: 'trades',
    kind: 'openorders-settle',
    // The account is empty after that, and its SOL can follow in the same step.
    then: 'openorders-close',
    title:
      'Tokens from old trades on Serum and OpenBook v1. They were paid out to the market and never moved to this wallet:',
    row: 'Old trades ',
    scan: () => 'Tokens from old trades on Serum or OpenBook v1',
    about: (d) =>
      d.openOrders ? ' · ' + d.openOrders + (d.openOrders === 1 ? ' open order is' : ' open orders are') + ' cancelled first' : '',
    left: 'Tokens from old trades left as they are',
    noun: 'account',
    refused: 'Collecting old trades',
    app: 'The order book',
    place: 'the order books',
    step: 'Old trades'
  }
]);
const appOf = (/** @type {any} */ row) => DEPOSIT_APPS.find((app) => app.kind === row.kind) ?? DEPOSIT_APPS[0];
/** Every deposit in a full report. Reports of older SDKs list only Save. @param {any} report */
export const depositsOf = (report) => report?.deposits ?? report?.saveDeposits ?? [];
/** One line per deposit for a scan without a key. @param {any} d */
export const scanLine = (d) => appOf(d).scan(d) + ': about ' + amounts(d, estimated) + ' before fees.';

/** The most SOL one claim may cost: new token accounts for two tokens and the network fee. */
const SOL_LIMIT = 6_100_000n;

/** One line per result. @param {any} row @param {(lamports: bigint) => string} sol */
export function depositLine(row, sol) {
  const app = DEPOSIT_APPS.find((entry) => entry.kind === row.kind);
  if (!app && DEPOSIT_APPS.some((entry) => entry.then === row.kind)) return findLine(row, sol);
  const words = app ?? DEPOSIT_APPS[0],
    at = '  ' + words.row + short(row.account);
  if (row.state === 'settled')
    return (
      at +
      ' · +' +
      amounts(row, (asset) => BigInt(asset.netRaw)) +
      (row.partial ? ' (the free part; the rest is lent out and stays ' + (app?.kind === 'kamino-withdraw' ? 'at' : 'in') + ' ' + words.place + ')' : '') +
      (row.returnedLamports ? ' · ' + sol(BigInt(row.returnedLamports)) + ' back from the closed position' : '') +
      (row.depositLamports ? ' · ' + sol(BigInt(row.depositLamports)) + ' paid for new token accounts' : '') +
      ' · ' +
      row.signature
    );
  if (row.state === 'pending')
    return at + ' · signed, outcome pending. Check the signature before retrying: ' + row.signature;
  if (row.state === 'failed') return at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  if (row.reason === 'ACCOUNT_CHANGED')
    return at + ' · changed while it was checked. Nothing was signed. Run the same command again.';
  if (row.reason === 'SAVE_UNAVAILABLE' || row.reason === 'DEPOSIT_UNAVAILABLE')
    return at + ' · ' + words.app + ' cannot pay it out right now. Nothing was signed. Try again later.';
  return at + ' · not withdrawn (' + row.reason + '), nothing was signed. Run the same command again.';
}

/**
 * Offers what the wallet has in one closed app and collects it after a yes. Each deposit is one
 * checked transaction, paid out in its own tokens.
 * @param {DepositApp} app
 * @param {any} report the full SDK scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol?: (lamports: bigint) => string,
 *   yes?: boolean, allowed?: boolean, dryRun?: boolean, rpcUrl: string, maxFeeBps: number, fetcher?: typeof fetch,
 *   direct?: any, authorityKeys?: {mainnet?: string}, pinnedServiceWallet?: string, authorizationBytes?: Buffer}} io
 */
export async function claimDeposits(
  app,
  report,
  signer,
  {
    log,
    ask,
    sol = (n) => tokenAmount(n, 9, 'So11111111111111111111111111111111111111112'),
    yes,
    allowed,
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
  const deposits = depositsOf(report).filter((/** @type {any} */ d) => d.kind === app.kind);
  if (!deposits.length) return [];
  const {claimDirect, SECURITY_CODES, DIRECT_KINDS} = direct ?? (await import('solsaver-sdk/direct')),
    bps = BigInt(DIRECT_KINDS[app.kind]),
    after = app.then ? DIRECT_KINDS[app.then] : undefined,
    them = deposits.length > 1 ? 'them' : 'it';
  log('');
  log(app.title);
  for (const d of deposits) {
    const fee = (/** @type {any} */ asset) => (asset.estimatedRaw * bps) / 10000n;
    log(
      '  ' +
        amounts(d, estimated) +
        ' · service fee ' +
        amounts(d, fee) +
        ' · you receive about ' +
        amounts(d, (asset) => asset.estimatedRaw - fee(asset)) +
        app.about(d)
    );
  }
  log(
    'Service fee ' +
      Number(bps) / 100 +
      '%, taken from what is paid out. Network fees and any new token account are paid in SOL. One checked transaction per ' +
      app.noun +
      '.'
  );
  // Only accounts without an open order close in the same run; the others wait for the next scan.
  const closing = deposits.filter((/** @type {any} */ d) => !d.openOrders && d.lamports > 0n);
  const closes = after !== undefined && maxFeeBps >= after && closing.length > 0;
  if (closes)
    log(
      'Each empty account is then closed: about ' +
        sol(closing.reduce((/** @type {bigint} */ n, /** @type {any} */ d) => n + d.lamports, 0n)) +
        ' before a service fee of ' +
        after / 100 +
        '%.'
    );
  if (app.kind === 'kamino-withdraw')
    log('When the last deposit leaves, Kamino closes the position. Its SOL, about 0.024, comes back without a service fee.');
  if (deposits.some((/** @type {any} */ d) => assetsOf(d).some((/** @type {any} */ a) => SYMBOLS[a.mint] === 'SOL')))
    log('A SOL deposit arrives as wrapped SOL (WSOL). Unwrap it at https://solsaver.site at no charge.');
  if (BigInt(maxFeeBps) < bps) {
    log('That fee is above your --max-fee-percent. ' + app.left + '.');
    return [];
  }
  if (dryRun) {
    log('Dry run: nothing was withdrawn from ' + app.place + '.');
    return [];
  }
  if (yes && !allowed) {
    log(app.left + ': --yes covers token accounts only. Add --' + app.flag + ' to withdraw ' + them + ' too.');
    return [];
  }
  if (!yes && (await ask('Type CLAIM to withdraw ' + them + ', or press Enter to skip: ')).trim() !== 'CLAIM') {
    log(app.left + '.');
    return [];
  }
  const authorization = await authorizeRecipient({
      fetcher,
      authorityKeys,
      pinnedServiceWallet,
      authorizationBytes
    }),
    cap = Math.min(maxFeeBps, authorization.maxFeeBps);
  /** @type {any[]} */
  const rows = [];
  try {
    const policy = directPolicy(signer, rpcUrl, fetcher, -SOL_LIMIT, undefined);
    await claimDirect({
      report,
      signer: policy.signer,
      kinds: [app.kind, ...(closes && cap >= after ? [app.then] : [])],
      // Nothing but these accounts: an empty one the owner declined to close stays as it is.
      accounts: deposits.map((/** @type {any} */ d) => d.account),
      rpc: rpcUrl,
      serviceWallet: authorization.serviceWallet,
      maxFeeBps: cap,
      fetcher: policy.fetcher,
      onStep: (/** @type {any} */ row) => {
        rows.push(row);
        log(depositLine(row, sol));
      }
    });
    return rows;
  } catch (error) {
    // What this step already claimed stays in the result.
    throw Object.assign(refusal(error, app.refused, SECURITY_CODES), {rows});
  }
}
