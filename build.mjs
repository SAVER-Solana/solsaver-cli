// Bundles the client into one readable, unminified Node file that operators can inspect.
import {build} from 'esbuild';

await build({
  entryPoints: ['cli/solsaver.mjs'],
  bundle: true,
  alias: {punycode: 'punycode/' },
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  outfile: 'dist/solsaver-cli.cjs',
  minify: false,
  legalComments: 'inline'
});

// Exercise the exact artifact that will be attested, without RPC or wallet access.
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
const coverage = JSON.parse(execFileSync(process.execPath, [
  'dist/solsaver-cli.cjs', 'operator', 'coverage',
], {encoding:'utf8',env:{}}));
assert.equal(new Set(coverage.map(row=>row.name)).size, 44);
// SDK 0.22.0 added LaunchLab SOL and Meteora DBC creator payouts as single-use grants.
assert.equal(coverage.filter(row=>row.mode==='manual-or-inventory').length, 23);
assert.equal(coverage.find(row=>row.name==='raydium-launchlab')?.mode, 'launch-sol');
assert.equal(coverage.find(row=>row.name==='meteora-dbc-creator')?.mode, 'dbc-creator');
// SDK 0.24.0 added Mango Markets account closes and Marinade ticket claims.
assert.equal(coverage.find(row=>row.name==='mango-v4-accounts')?.mode, 'mango-close');
assert.equal(coverage.find(row=>row.name==='marinade-tickets')?.mode, 'marinade-claim');
