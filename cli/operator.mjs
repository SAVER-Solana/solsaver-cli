// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
const pinned = {
  'package.json':
    '994175c7bd86ea79c4a57a7c4f1c9665973b33f1055b6aed6f5a7c7f3c283f1c',
  'index.js':
    'c3d92d48f9a9395a23474e34795db45445530b466f727a4e5d5fc0b6f0645e4d',
  'auto.js': 'bc51b712a6dd7f953873581aed88a9f704b995f92c22e91a000b0c75db25350d',
  'bulk.js': 'b8050014188c1a71eae2beb644600ef45bdebf2d236d4c7fcd1d4b74e03ecec5',
  'eligibility.js':
    'bab24cc891768667d27ed0d28962ebf5836e4592b99fed9f7ec54fa705200996',
  'routes.js':
    '6fa0ab55c45578659d68554674aa06a4158b7720756dd0a201f422091669d1cb',
  'modules.js':
    '6cb6ad6cb358bf371dcf8ac5f0089bd422da6caa4aa4bd0b281334d16a1938c8',
  'operator/package.json':
    '4887c93bc4fcc336ef9dd056a89236b48bfff7901b6ecf4a77f3908cef7c84a2',
  'operator/package-lock.json':
    'f08009c523fd2bbf8ef68ca8fdccbbed9b5977ca817687b937b7c2f280755b93',
  'operator/cli.mjs':
    '3bf7eeb8e4b713e94c0300ba9449b6fa38525ce71848b5e71058752c1f9b9b44',
  'operator/index.mjs':
    '2660f38cd46826fe8a78c09bcda791716b9a582d95b9432839181ad7945c4c4b',
  'operator/verify.mjs':
    '76253d02236446eaf90fd58973d2b33a1e6a097d7437722f9da54d96ec9ee46f',
};
const root = process.env.SOLSAVER_SDK_ROOT;
if (!root || !isAbsolute(root))
  throw Error('Set SOLSAVER_SDK_ROOT to the absolute reviewed SDK checkout.');
for (const [file, expected] of Object.entries(pinned)) {
  const digest = createHash('sha256')
    .update(await readFile(join(root, file)))
    .digest('hex');
  if (digest !== expected)
    throw Error('Operator source changed. Check the pinned SDK revision.');
}
const { command } = await import(
  pathToFileURL(join(root, 'operator/cli.mjs')).href
);
await command(process.argv.slice(2));
