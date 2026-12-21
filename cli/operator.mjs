// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
const pinned = {
  'package.json':
    '3fbf1fb9ba0266be4e20f3c80a9be997753d19a1b44e3a27d4142c7ba67f5bd5',
  'index.js':
    'c3d92d48f9a9395a23474e34795db45445530b466f727a4e5d5fc0b6f0645e4d',
  'auto.js': 'bc51b712a6dd7f953873581aed88a9f704b995f92c22e91a000b0c75db25350d',
  'bulk.js': '896c97c55a7348bb0c2edd7f58ebbdea132a7b1283cc27ff93577afe4ac4fefc',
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
    'c2b7b2c08b7ed85eb11b10588ac55bdbd9dd454e9fc749c4a98c02797242ba9d',
  'operator/index.mjs':
    '202473ea691ac7b1e6d95c75df0e8f7903f9a5e55267c769014d669e0fb92820',
  'operator/verify.mjs':
    'fccac4044ec80ef1c78f3341838f23a7c6803d735b01bcf52b3f446229acc2fc',
  'operator/creator.mjs':
    'ac0c6ac052b8bb0f0f66db414000589313086de05ad9a2565e1e6bc58e8300d3',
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
