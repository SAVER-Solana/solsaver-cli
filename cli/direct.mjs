// @ts-check
// After the token claim: SOL outside token accounts that this client checks on its own before
// signing. Today that is deactivated stake. The fee recipient and the highest rate come from the
// authorization signed by the key built into this client, never from the server's word.
import {BULK_AUTHORITY_KEYS} from './authority.mjs';
import {verifyRecipientAuthorization} from './recipient-authorization.mjs';
import {VerifyError} from './verify.mjs';

const short = (/** @type {string} */ a) => a.slice(0, 4) + '…' + a.slice(-4);

/** One line per stake account. @param {any} row @param {(lamports: bigint) => string} sol */
export function stakeLine(row, sol) {
  const at = 'Stake ' + short(row.account);
  if (row.state === 'settled')
    return '  ' + at + ' · +' + sol(BigInt(row.netLamports)) + ' · ' + row.signature;
  if (row.state === 'pending')
    return '  ' + at + ' · sent, not confirmed yet. Check it on an explorer: ' + row.signature;
  if (row.state === 'failed')
    return '  ' + at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  // Skipped: checked and not signed. Say why, since the next step depends on it.
  if (row.reason === 'REVIEW_ON_SITE')
    return '  ' + at + ' · another stake authority or a lockup: withdraw it at https://solsaver.site.';
  if (row.reason === 'ACCOUNT_CHANGED') return '  ' + at + ' · changed after the scan and was left as it is.';
  if (row.reason === 'PLAN_EXPIRED')
    return '  ' + at + ' · the check took too long, nothing was signed. Run the same command again.';
  return '  ' + at + ' · not withdrawn (' + row.reason + '), nothing was signed. Run the same command again.';
}

/**
 * @param {any} report the SDK quick scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol: (lamports: bigint) => string,
 *   yes?: boolean, stake?: boolean, dryRun?: boolean, rpcUrl: string, maxFeeBps: number, fetcher?: typeof fetch, direct?: any,
 *   authorityKeys?: {mainnet?: string}, pinnedServiceWallet?: string, authorizationBytes?: Buffer}} io
 */
export async function claimOthers(
  report,
  signer,
  {
    log,
    ask,
    sol,
    yes,
    stake,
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
  const claims = (report?.claims || []).filter((/** @type {any} */ c) => c.kind === 'stake-withdraw');
  if (!claims.length) return [];
  const {claimDirect, SECURITY_CODES, DIRECT_KINDS} = direct ?? (await import('solsaver-sdk/direct'));
  // The highest rate the SDK accepts for a stake withdrawal; the server's plan must not exceed it.
  const bps = BigInt(DIRECT_KINDS?.['stake-withdraw'] ?? 300),
    total = claims.reduce((/** @type {bigint} */ n, /** @type {any} */ c) => n + BigInt(c.lamports), 0n),
    fee = claims.reduce(
      (/** @type {bigint} */ n, /** @type {any} */ c) => n + (BigInt(c.lamports) * bps) / 10000n,
      0n
    );
  log('');
  log(
    'Deactivated stake: ' +
      sol(total) +
      ' in ' +
      claims.length +
      (claims.length === 1 ? ' stake account' : ' stake accounts') +
      '. Service fee ' +
      Number(bps) / 100 +
      '% (about ' +
      sol(fee) +
      '), about ' +
      sol(total - fee) +
      ' to this wallet before network fees. One checked transaction per account.'
  );
  if (BigInt(maxFeeBps) < bps) {
    log('That fee is above your --max-fee-percent, so the stake was left as it is.');
    return [];
  }
  if (dryRun) {
    log('Dry run: the stake was not withdrawn.');
    return [];
  }
  // --yes answers for the token claim. The stake is principal, often far larger, so an unattended
  // run takes it out only when the owner named it.
  if (yes && !stake) {
    log('Stake left as it is: --yes covers token accounts only. Add --stake to withdraw it too.');
    return [];
  }
  if (!yes && (await ask('Type CLAIM to withdraw it, or press Enter to skip: ')).trim() !== 'CLAIM') {
    log('Stake left as it is.');
    return [];
  }
  // The same recipient rules as the token claim: a local authorization file or --service-wallet
  // given on the command line must agree with the signed authorization.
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
  let authorization;
  try {
    authorization = verifyRecipientAuthorization(Buffer.from(raw, 'utf8'), authorityKeys.mainnet, {
      cluster: 'mainnet'
    });
  } catch (error) {
    throw new VerifyError(/** @type {Error} */ (error).message);
  }
  if (pinnedServiceWallet !== undefined && pinnedServiceWallet !== authorization.serviceWallet)
    throw new VerifyError('The service wallet does not match the signed recipient authorization.');
  try {
    return await claimDirect({
      report,
      signer,
      rpc: rpcUrl,
      serviceWallet: authorization.serviceWallet,
      maxFeeBps: Math.min(maxFeeBps, authorization.maxFeeBps),
      fetcher,
      onStep: (/** @type {any} */ row) => log(stakeLine(row, sol))
    });
  } catch (error) {
    const code = /** @type {Error} */ (error).message;
    const signature = /** @type {any} */ (error).signature;
    if (signature)
      throw new VerifyError(
        'Stake withdrawal ' +
          signature +
          ' settled differently from its review (' +
          code +
          '). Nothing more is sent: contact support@solsaver.site with this signature.'
      );
    if (SECURITY_CODES.includes(code) || ['WRONG_KEYPAIR', 'WRONG_CHAIN', 'SCAN_REQUIRED'].includes(code))
      throw new VerifyError('Stake withdrawal refused (' + code + '). That transaction was not signed.');
    throw error;
  }
}
