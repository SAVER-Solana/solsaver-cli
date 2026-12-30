// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const pinned = {
  'package.json': '76a828a43aa9c40877f349e01ad57c79022c5bbc9382d46e0ac607d6878f335a',
  'index.js': '5bf316a320a780b674ee4e05d428290932dd860c6c7b2f673d6c40710579e2fc',
  'auto.js': '23655b5c9f8a1b58511ea33485c31e1435dcc261f053855b1e3bab33b65b09e2',
  'bulk.js': 'dc57d55fafd9b9a2a1fddd975b84e3f1b52af7bbf936c6fc3814f39d926e1d8f',
  'eligibility.js': '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
  'routes.js': 'd6b37002d9b07207b7b55fc248ffb63a1e79016115022d686db8f757bff610c1',
  'modules.js': '26cdd71fd8fd1a4746720ef0b6816d33e8c266ff8dfddffdde1d2f0c848edd45',
  'operator/package.json': '4887c93bc4fcc336ef9dd056a89236b48bfff7901b6ecf4a77f3908cef7c84a2',
  'operator/package-lock.json': 'f08009c523fd2bbf8ef68ca8fdccbbed9b5977ca817687b937b7c2f280755b93',
  'operator/cli.mjs': '771af8479468945b96895920896e84df9d5818cd504f269d3bf3e2aff25b28ce',
  'operator/index.mjs': 'a5a23809f28aaa42886945fdaa232489ac7e0040c2fc80283e2a742b96c8b413',
  'operator/verify.mjs': '1798b1b684b14b0831978550a38b994651336ed7fd38384bf898bbeef890bd64',
  'operator/creator.mjs': '054c6623be5ab4c56f8eacecdd55e9f3d78aba1f1efa1b301bc55e9468643321'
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
