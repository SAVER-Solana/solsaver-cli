// @ts-check
// After the token claim: SOL outside token accounts that this client checks on its own before
// signing: deactivated stake, and leftover program-deploy buffers. The fee recipient and the highest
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
    return '  ' + at + ' · sent, not confirmed yet. Check it on an explorer: ' + row.signature;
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
  const authorize = async () => {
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
  };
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
    const code = /** @type {Error} */ (error).message;
    const signature = /** @type {any} */ (error).signature;
    if (signature)
      throw new VerifyError(
        words.refused +
          ' ' +
          signature +
          ' settled differently from its review (' +
          code +
          '). Nothing more is sent: contact support@solsaver.site with this signature.'
      );
    if (SECURITY_CODES.includes(code) || ['WRONG_KEYPAIR', 'WRONG_CHAIN', 'SCAN_REQUIRED'].includes(code))
      throw new VerifyError(words.refused + ' refused (' + code + '). That transaction was not signed.');
    throw error;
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
