// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const pinned = {
  'package.json': 'ceb9e795288744e9b629dea3cdda3cdfd013a81ca6fee6acec78787231232047',
  'index.js': '07fd6b756aebf0fba9f0a795a70105345f21433792dcd23f60e7a210b165bd84',
  'auto.js': '5ddad1df68b339571fe49233e801cd127af0477b969d259f2d20a727d2c9a306',
  'bulk.js': '305911e95a18da8412cbcfb7cc8464964306cb88d10b90504f5f5d81d65d4d41',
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
