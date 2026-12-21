import { scanFull, expectedModules } from 'solsaver-sdk';

export async function runScan(
  options,
  terminal = process.stderr,
  output = console.log,
) {
  if (
    Object.keys(options).some(
      (k) =>
        ![
          'wallet',
          'json',
          'review',
          'quote',
          'max-fee-percent',
          'min-net-lamports',
        ].includes(k),
    )
  )
    throw Error(
      'Scan accepts a public --wallet address only. Never supply a keypair.',
    );
  if (!options.wallet) throw Error('Pass --wallet PUBLIC_ADDRESS.');
  if ((options.review || options.quote) && (!terminal.isTTY || options.json))
    throw Error(
      'Review links and job codes require a private terminal without --json.',
    );
  if (options.quote && options.review)
    throw Error('Choose either --quote or --review.');
  if (options.quote) {
    if (
      !/^[1-9][0-9]{0,19}$/.test(options['min-net-lamports'] || '') ||
      !options['max-fee-percent'] ||
      Number(options['max-fee-percent']) > 10
    )
      throw Error(
        'Quote requires --min-net-lamports and --max-fee-percent (up to 10).',
      );
  } else if (options['min-net-lamports'] || options['max-fee-percent'])
    throw Error('Fee and minimum options require --quote.');
  const interactive = terminal.isTTY && !options.json;
  let progress = '';
  const result = await scanFull(options.wallet, {
    integrationKey: process.env.SOLSAVER_INTEGRATION_KEY || undefined,
    ...(interactive
      ? {
          onHumanCheck: ({ url }) =>
            terminal.write(
              'Open privately and select Start deeper scan: ' + url + '\n',
            ),
          onProgress: ({ modulesFinished }) => {
            const next = modulesFinished + '/' + expectedModules.length;
            if (progress !== next)
              terminal.write('Modules finished: ' + next + '\n');
            progress = next;
          },
        }
      : {}),
  });
  const routes = result.routes;
  const summary = {
    ...routes,
    bulk: result.recoverySummary,
    exitCode: routes.complete ? 0 : 2,
  };
  if (options.json) output(JSON.stringify(summary));
  else {
    output(
      routes.complete
        ? 'Full scan complete'
        : 'Incomplete scan. Do not act on this report.',
    );
    for (const m of routes.modules)
      output([m.name, m.status, m.findings, m.route].join('  '));
    output(
      'History rows: ' +
        routes.historyRows +
        ' | Nonces: ' +
        routes.nonceRows +
        ' | Bulk candidates: ' +
        summary.bulk.bulkCandidateAccounts +
        ' | Bulk gross before fees: ' +
        summary.bulk.bulkGrossLamports +
        ' lamports',
    );
    output(
      'Rows can overlap. Only eligible empty accounts and excess rent qualify for bulk recovery.',
    );
  }
  if (!routes.complete) return 2;
  if (options.review) {
    const link = await result.createReviewLink();
    terminal.write('Private wallet review (one time): ' + link.url + '\n');
  }
  if (options.quote) {
    const [whole, decimals = ''] = options['max-fee-percent'].split('.');
    const job = await result.prepareBulk({
      maxFeeBps: Number(whole) * 100 + Number(decimals.padEnd(2, '0')),
      minEstimatedNetLamports: BigInt(options['min-net-lamports']),
    });
    output(JSON.stringify(job.estimate));
    terminal.write(
      'Private --job code for claim --dry-run: ' + job.exportClaimCode() + '\n',
    );
  }
  return 0;
}
