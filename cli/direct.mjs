// @ts-check
// After the token claim: SOL outside token accounts that this client checks on its own before
// signing. Today that is deactivated stake. The fee recipient and the highest rate come from the
// authorization signed by the key built into this client, never from the server's word.
import {BULK_AUTHORITY_KEYS} from './authority.mjs';
import {verifyRecipientAuthorization} from './recipient-authorization.mjs';
import {VerifyError} from './verify.mjs';

const short = (/** @type {string} */ a) => a.slice(0, 4) + '…' + a.slice(-4);

/** @param {any} row @param {(lamports: bigint) => string} sol */
function line(row, sol) {
  const at = 'Stake ' + short(row.account);
  if (row.state === 'settled')
    return '  ' + at + ' · +' + sol(BigInt(row.netLamports)) + ' · ' + row.signature;
  if (row.state === 'pending')
    return '  ' + at + ' · sent, not confirmed yet. Check it on an explorer: ' + row.signature;
  if (row.state === 'failed')
    return '  ' + at + ' · not confirmed (' + row.reason + '). Run the same command again.';
  return row.reason === 'REVIEW_ON_SITE'
    ? '  ' + at + ' · another stake authority or a lockup: withdraw it at https://solsaver.site.'
    : '  ' + at + ' · changed after the scan and was left as it is.';
}

/**
 * @param {any} report the SDK quick scan of the keypair wallet
 * @param {any} signer the keypair signer
 * @param {{log: (line: string) => void, ask: (q: string) => Promise<string>, sol: (lamports: bigint) => string,
 *   yes?: boolean, dryRun?: boolean, rpcUrl: string, maxFeeBps: number, fetcher?: typeof fetch, direct?: any,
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
  const total = claims.reduce((/** @type {bigint} */ n, /** @type {any} */ c) => n + BigInt(c.lamports), 0n);
  log('');
  log(
    'Deactivated stake: ' +
      sol(total) +
      ' in ' +
      claims.length +
      (claims.length === 1 ? ' stake account' : ' stake accounts') +
      ', withdrawn to this wallet. Service fee 3%, one checked transaction per account.'
  );
  if (dryRun) {
    log('Dry run: the stake was not withdrawn.');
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
  const {claimDirect, SECURITY_CODES} = direct ?? (await import('solsaver-sdk/direct'));
  try {
    return await claimDirect({
      report,
      signer,
      rpc: rpcUrl,
      serviceWallet: authorization.serviceWallet,
      maxFeeBps: Math.min(maxFeeBps, authorization.maxFeeBps),
      fetcher,
      onStep: (/** @type {any} */ row) => log(line(row, sol))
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
