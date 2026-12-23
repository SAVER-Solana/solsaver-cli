// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const pinned = {
  'package.json': '66760168381b36d9ca507c592a38d1e80efba8f3d4a21507ef927374728f358e',
  'index.js': '4ef7b4317b5d2eb5cdaa83f902c2ab428ced311d7f8db4e9cfd6bb9447b2a7a4',
  'auto.js': 'bc51b712a6dd7f953873581aed88a9f704b995f92c22e91a000b0c75db25350d',
  'bulk.js': '896c97c55a7348bb0c2edd7f58ebbdea132a7b1283cc27ff93577afe4ac4fefc',
  'eligibility.js': 'bab24cc891768667d27ed0d28962ebf5836e4592b99fed9f7ec54fa705200996',
  'routes.js': '6fa0ab55c45578659d68554674aa06a4158b7720756dd0a201f422091669d1cb',
  'modules.js': 'e03f34d179dc04f5d68b12a7941188f9573545a78cc25b202b9508f277172221',
  'operator/package.json': '4887c93bc4fcc336ef9dd056a89236b48bfff7901b6ecf4a77f3908cef7c84a2',
  'operator/package-lock.json': 'f08009c523fd2bbf8ef68ca8fdccbbed9b5977ca817687b937b7c2f280755b93',
  'operator/cli.mjs': '771af8479468945b96895920896e84df9d5818cd504f269d3bf3e2aff25b28ce',
  'operator/index.mjs': 'fb3f59834982f6f565193304bbfdd31818aaead037df65b904577083f8befb1d',
  'operator/verify.mjs': '8b2e2adf76da93b095737ac9bb4dc475c63c68f43421df4714a72eece9aa0824',
  'operator/creator.mjs': 'ac0c6ac052b8bb0f0f66db414000589313086de05ad9a2565e1e6bc58e8300d3'
};
const root = process.env.SOLSAVER_SDK_ROOT;
if (!root || !isAbsolute(root)) throw Error('Set SOLSAVER_SDK_ROOT to the absolute reviewed SDK checkout.');
for (const [file, expected] of Object.entries(pinned)) {
  const digest = createHash('sha256')
    .update(await readFile(join(root, file)))
    .digest('hex');
  if (digest !== expected) throw Error('Operator source changed. Check the pinned SDK revision.');
}
const {command} = await import(pathToFileURL(join(root, 'operator/cli.mjs')).href);
await command(process.argv.slice(2));
