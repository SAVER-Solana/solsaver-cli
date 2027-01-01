import {classifyModule} from './eligibility.mjs';
import {findsOf, tokenAmount} from './direct.mjs';
import {scanFull, expectedModules} from 'solsaver-sdk';

// Exact lamports as SOL, without floating point.
function amount(lamports) {
  const n = BigInt(lamports);
  return (
    n / 1000000000n +
    '.' +
    String(n % 1000000000n)
      .padStart(9, '0')
      .replace(/0{1,3}$/, '')
  );
}
// Apply the shared discovery policy even with the bundled older SDK.
function reviewRoutes(result) {
  const routes = result.routes;
  if (!routes.complete) return routes;
  const rows = new Map((result.modules || []).map(m=>[m.name,m.findings]));
  const modules = routes.modules.map(m => rows.has(m.name)
    ? {...m,route:classifyModule(m.name,rows.get(m.name),true,expectedModules)} : m);
  return {
    ...routes,
    modules,
    ownerReview: routes.ownerReview || modules.some((m) => m.route === 'owner-review')
  };
}
function webCounts(result) {
  return {
    closeOnlyReviewAccounts: result.closeOnlyReviewAccounts ?? 0,
    withheldReviewAccounts: result.withheldReviewAccounts ?? 0
  };
}
function showWebAccounts(result, log) {
  const {closeOnlyReviewAccounts, withheldReviewAccounts} = webCounts(result);
  if (closeOnlyReviewAccounts) log('  Close authority only (wallet review): ' + closeOnlyReviewAccounts);
  if (withheldReviewAccounts) log('  Token-2022 with withheld fees (may overlap with excess rent): ' + withheldReviewAccounts);
}
export async function runScan(options, terminal = process.stderr, output = console.log) {
  if (
    Object.keys(options).some(
      (k) => !['wallet', 'json', 'review', 'quote', 'max-fee-percent', 'min-net-lamports'].includes(k)
    )
  )
    throw Error('Scan accepts a public --wallet address only. Never supply a keypair.');
  if (!options.wallet) throw Error('Pass a public address: scan <address>.');
  if ((options.review || options.quote) && (!terminal.isTTY || options.json))
    throw Error('Review links and job codes require a private terminal without --json.');
  if (options.quote && options.review) throw Error('Choose either --quote or --review.');
  if (options.quote) {
    if (
      !/^[1-9][0-9]{0,19}$/.test(options['min-net-lamports'] || '') ||
      !options['max-fee-percent'] ||
      Number(options['max-fee-percent']) > 10
    )
      throw Error('Quote requires --min-net-lamports and --max-fee-percent (up to 10).');
  } else if (options['min-net-lamports'] || options['max-fee-percent'])
    throw Error('Fee and minimum options require --quote.');
  const interactive = terminal.isTTY && !options.json;
  let progress = '';
  let result;
  try {
    result = await scanFull(options.wallet, {
      integrationKey: process.env.SOLSAVER_INTEGRATION_KEY || undefined,
      ...(interactive
        ? {
            onHumanCheck: ({url}) =>
              terminal.write('Open privately and select Start deeper scan: ' + url + '\n'),
            onProgress: ({modulesFinished}) => {
              const next = modulesFinished + '/' + expectedModules.length;
              if (progress !== next) terminal.write('Modules finished: ' + next + '\n');
              progress = next;
            }
          }
        : {})
    });
  } catch (error) {
    throw friendly(error);
  }
  const routes = reviewRoutes(result);
  const summary = {
    ...routes,
    ...webCounts(result),
    bulk: result.recoverySummary,
    stakeLamports: result.stakeLamports.toString(),
    stakeAccounts: result.stakeAccounts,
    exitCode: routes.complete ? 0 : 2
  };
  if (options.json) output(JSON.stringify(summary));
  else if (!routes.complete) {
    const missing = routes.modules.filter((m) => m.status !== 'complete');
    output('Incomplete scan. Do not act on this report.');
    output(
      'Not finished: ' +
        (missing.length ? missing.map((m) => m.name).join(', ') : 'history or account check') +
        '. Run the same command again.'
    );
  } else {
    const {bulkCandidateAccounts: accounts, bulkGrossLamports: gross} = summary.bulk;
    output('Full scan complete: all ' + routes.modules.length + ' sources checked.');
    output('');
    if (result.stakeLamports > 0n)
      output(
        'Withdrawable SOL from stake accounts before fees: about ' +
          amount(summary.stakeLamports) +
          ' SOL in ' +
          summary.stakeAccounts +
          (summary.stakeAccounts === 1 ? ' stake account.' : ' stake accounts.')
      );
    output(
      accounts
        ? 'Claimable now: about ' +
            amount(gross) +
            ' SOL before fees, in ' +
            accounts +
            (accounts === 1 ? ' token account.' : ' token accounts.')
        : 'No empty token accounts or excess rent qualify for bulk recovery.'
    );
    const save = result.saveDeposits ?? [];
    for (const d of save)
      output(
        'Deposit in Save (closing, its website goes offline on 1 March 2027): about ' +
          tokenAmount(d.estimatedRaw, d.decimals, d.mint) +
          ' before fees.'
      );
    const review = routes.modules.filter((m) => m.route === 'owner-review'),
      inventory = routes.modules.filter((m) => m.route === 'inventory');
    if (review.length || routes.historyRows || routes.nonceRows || result.closeOnlyReviewAccounts || result.withheldReviewAccounts) {
      output('Worth a review (may or may not pay out):');
      showWebAccounts(result, output);
      for (const m of review) output('  ' + m.name + '  ' + m.findings);
      if (review.some((m) => m.name === 'vote-withdraw-authority'))
        output(
          '  Retired validator: the withdraw authority can take out the whole vote-account balance at https://solsaver.site (key file: see operator, vote-withdraw).'
        );
      if (routes.nonceRows) output('  nonce accounts  ' + routes.nonceRows);
      if (routes.historyRows) output('  history rows  ' + routes.historyRows);
    }
    if (inventory.length)
      output('Other holdings: ' + inventory.map((m) => m.name + ' ' + m.findings).join(', '));
    output('');
    const finds = findsOf(result);
    if (finds.length)
      output(
        'Claimable with the wallet file too: about ' +
          amount(finds.reduce((n, c) => n + c.lamports, 0n).toString()) +
          ' SOL before fees, in ' +
          finds.length +
          (finds.length === 1 ? ' other find.' : ' other finds.')
      );
    if (accounts || save.length || result.claims.length)
      output('Claim with the wallet file on this computer:  claim --keypair <file>');
    if (routes.ownerReview || result.stakeLamports > 0n)
      output('Review with a wallet app at https://solsaver.site or run scan <address> --review in a private terminal.');
  }
  if (!routes.complete) return 2;
  if (options.review) {
    // Opens Claim all once this wallet is connected there: everything the web can claim, for review.
    const link = await result.createReviewLink({claimAll: true});
    terminal.write('Private claim link (one time, opens Claim all when you connect this wallet): ' + link.url + '\n');
  }
  if (options.quote) {
    const [whole, decimals = ''] = options['max-fee-percent'].split('.');
    const job = await result.prepareBulk({
      maxFeeBps: Number(whole) * 100 + Number(decimals.padEnd(2, '0')),
      minEstimatedNetLamports: BigInt(options['min-net-lamports'])
    });
    output(JSON.stringify(job.estimate));
    terminal.write('Private --job code for claim --dry-run: ' + job.exportClaimCode() + '\n');
  }
  return 0;
}

/*
 * One-command claim: finds what the wallet can claim, asks SOLSAVER for a quote and returns the job
 * code. It never signs. The claim that follows checks every transaction exactly as with --job.
 */
/** What to tell a person for each SDK error code. Unknown codes keep the SDK's own message. */
const MESSAGES = {
  BULK_NOT_AVAILABLE:
    'Command-line claims are closed right now. Nothing was signed. Claim in your browser at https://solsaver.site or try again later.',
  BULK_PAUSED:
    'Command-line claims are paused right now. Nothing was signed. Run the same command again later.',
  BULK_LIMIT:
    'Other claims for this wallet are still running. Wait for them to finish, then run the same command again.',
  BELOW_BULK_THRESHOLD:
    'This wallet has too few accounts for a command-line claim. Claim in your browser at https://solsaver.site.',
  FEE_LIMIT: 'The service rate is above your --max-fee-percent. Nothing was signed.',
  BELOW_MINIMUM: 'What this wallet can claim is less than the network fees to claim it. Nothing was signed.',
  RATE_LIMITED: 'Too many requests. Wait a minute, then run the same command again.',
  SCAN_BUDGET: 'Scanning is at capacity for today and opens again at 00:00 UTC.',
  SCAN_FAILED: 'The scan did not finish. Run the same command again.',
  NETWORK_ERROR: 'solsaver.site could not be reached. Check your connection.',
  INVALID_ADDRESS: 'That is not a valid Solana address.',
  SCAN_BUDGET_DEEP: 'Full scans are paused for the rest of today and open again at 00:00 UTC.',
  SCAN_REQUEST_LIMIT:
    'Scan limit reached for now. Run the same command again later, or scan at https://solsaver.site.',
  TURNSTILE_REQUIRED:
    'A full scan needs a one-time browser check. Run this in a normal terminal without --json, or scan at https://solsaver.site.'
};
/** @param {any} error */
export function friendly(error) {
  const text = MESSAGES[/** @type {keyof typeof MESSAGES} */ (error?.code)];
  if (error?.name === 'SolsaverError' && text) return Object.assign(Error(text), {code: error.code});
  if (error?.name === 'TimeoutError') return Error('The scan took too long. Run the same command again.');
  return error;
}

/**
 * @param {string} wallet
 * @param {{maxFeeBps: number, minNetLamports?: bigint, log: (line: string) => void, sol: (lamports: bigint) => string, sdk?: any}} options
 * @returns {Promise<string | null>} the private job code, or null when there is nothing to claim
 */
export async function findJob(wallet, {maxFeeBps, minNetLamports = 1n, log, sol, sdk, keep}) {
  const {scan} = sdk ?? (await import('solsaver-sdk'));
  try {
    log('Checking ' + wallet + ' …');
    const report = await scan(wallet, {
      integrationKey: process.env.SOLSAVER_INTEGRATION_KEY || undefined,
      timeoutMs: 180000
    });
    if (!report.complete)
      throw Error('The account check was incomplete, so nothing was started. Run the same command again.');
    if (keep) keep.report = report;
    const found = report.bulkInventory;
    if (report.stakeLamports > 0n)
      log(
        'Also found: about ' +
          sol(report.stakeLamports) +
          ' in ' +
          report.stakeAccounts +
          (report.stakeAccounts === 1 ? ' stake account' : ' stake accounts') +
          ' you can withdraw.'
      );
    if (!found.accounts) {
      log('No token accounts qualify for bulk recovery. Review other findings at https://solsaver.site.');
      showWebAccounts(report, log);
      return null;
    }
    log(
      'Found ' +
        found.accounts +
        (found.accounts === 1 ? ' account' : ' accounts') +
        ' holding about ' +
        sol(found.grossLamports) +
        '.'
    );
    const job = await report.prepareBulk({
      // The SDK accepts caps up to 10%; a higher --max-fee-percent never raises the rate.
      maxFeeBps: Math.min(maxFeeBps, 1000),
      minEstimatedNetLamports: minNetLamports
    });
    return job.exportClaimCode();
  } catch (error) {
    if (error?.code === 'BELOW_MINIMUM' && minNetLamports > 1n) {
      log('Below your --min-net-sol after fees. Nothing was signed.');
      return null;
    }
    throw friendly(error);
  }
}

/**
 * After a claim with a key on this computer: the full 44-source check, started with a one-time
 * off-chain signature that proves the key holds the wallet (it cannot move funds), so no browser
 * check is needed. Lists what is left for a wallet app and, on a private terminal, a review link.
 * @param {string} wallet
 * @param {any} signer
 * @param {{log: (line: string) => void, sdk?: any, interactive?: boolean}} io
 */
export async function reportOthers(wallet, signer, {log, sdk, interactive = false, keep = {}}) {
  delete keep.report;
  delete keep.finds;
  log('');
  log(
    'Checking all ' +
      expectedModules.length +
      ' sources. This key signs a one-time proof that it holds the wallet; it cannot move funds.'
  );
  let result;
  try {
    const {scanFull} = sdk ?? (await import('solsaver-sdk'));
    result = await scanFull(wallet, {
      signer,
      integrationKey: process.env.SOLSAVER_INTEGRATION_KEY || undefined,
      timeoutMs: 420000
    });
  } catch (error) {
    log(
      'The full check did not run: ' +
        // With a key, a browser check is asked for only when the site turned the proof down.
        (error?.code === 'TURNSTILE_REQUIRED'
          ? "the site did not accept this key's proof. Check this computer's clock, or scan at https://solsaver.site."
          : friendly(error).message)
    );
    return null;
  }
  // What this client can claim itself is offered on its own, after this list.
  const direct = (result.claims || []).some((/** @type {any} */ c) => c.kind === 'buffer-close'),
    // Save positions with a loan are not among these and stay on the list for review.
    saved = new Set((result.saveDeposits || []).map((/** @type {any} */ d) => d.account)).size,
    finds = new Set(findsOf(result).map((/** @type {any} */ c) => c.account)),
    // A source leaves the list only when every one of its finds is offered here.
    offered = (/** @type {string} */ name) => {
      const rows = (result.modules || []).find((/** @type {any} */ m) => m.name === name)?.findings || [];
      return rows.length > 0 && rows.every((/** @type {any} */ f) => finds.has(f.account));
    };
  // Each find is read again on this computer's RPC, so a source that did not finish holds back only
  // its own finds, not those of the others.
  keep.finds = result;
  const routes = reviewRoutes(result),
    review = routes.modules.filter(
      (/** @type {any} */ m) =>
        m.route === 'owner-review' &&
        !(direct && m.name === 'program-buffers') &&
        !offered(m.name) &&
        !(saved && m.name === 'save-solend' && m.findings === saved)
    );
  if (!routes.complete) {
    log(
      'Full check finished with limited coverage (' +
        routes.modules.filter((/** @type {any} */ m) => m.status !== 'complete').length +
        ' sources unfinished). Run the same command again later.'
    );
    return {complete: false, review: [], nonceAccounts: routes.nonceRows};
  }
  keep.report = result;
  const nonces = (result.history?.nonces || []).filter((/** @type {any} */ n) => finds.has(n.account)).length,
    nonceRows = routes.nonceRows - nonces;
  if (review.length || nonceRows > 0 || routes.historyRows || result.closeOnlyReviewAccounts || result.withheldReviewAccounts) {
    // Records, not amounts: only the review shows which of them can be claimed.
    log('Other sources hold records for this wallet. Not all can be claimed; a wallet app shows which:');
    showWebAccounts(result, log);
    if (routes.historyRows) log('  history rows  ' + routes.historyRows);
    for (const m of review) log('  ' + m.name + '  ' + m.findings);
    if (nonceRows > 0) log('  nonce accounts  ' + nonceRows);
    if (interactive) {
      const link = await result.createReviewLink({claimAll: true}).catch(() => null);
      if (link) log('Claim the rest in your wallet app (one time, opens Claim all when you connect this wallet): ' + link.url);
      else log('Review them at https://solsaver.site.');
    } else log('Review them at https://solsaver.site.');
  } else if (routes.complete && !direct && !saved && !finds.size)
    log('Nothing else found in the ' + expectedModules.length + ' sources.');
  return {
    complete: routes.complete,
    ...webCounts(result),
    historyRows: routes.historyRows,
    review: review.map((/** @type {any} */ m) => ({name: m.name, findings: m.findings})),
    nonceAccounts: routes.nonceRows
  };
}
