// Bundles the client into one readable, unminified Node file that operators can inspect.
import {build} from 'esbuild';

await build({
  entryPoints: ['cli/solsaver.mjs'],
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node20',
  outfile: 'dist/solsaver-cli.cjs',
  minify: false,
  legalComments: 'inline'
});
