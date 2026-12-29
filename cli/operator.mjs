// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const pinned = {
  'package.json': 'dfe44c26aecb4541798b45638c3555f8082760a16c8b32525225e013ea0c49ae',
  'index.js': '6bfcf8113148d3f14b114572b1b32c743b1757e506503557c4427937f287852e',
  'auto.js': '5ddad1df68b339571fe49233e801cd127af0477b969d259f2d20a727d2c9a306',
  'bulk.js': '458f31f1cf2e34945a06d7d05b001999422d437d40ddf16a4217fd27972458aa',
  'eligibility.js': '9fb21ea9468eb0357f2928cc4a0725786bf6009e47572073fe29b67bb20dd765',
  'routes.js': 'd6b37002d9b07207b7b55fc248ffb63a1e79016115022d686db8f757bff610c1',
  'modules.js': 'f4917ac2c83399305c689e7dbbdd0e661f3c99c94a338cd890dd690a1f4a3fac',
  'operator/package.json': '4887c93bc4fcc336ef9dd056a89236b48bfff7901b6ecf4a77f3908cef7c84a2',
  'operator/package-lock.json': 'f08009c523fd2bbf8ef68ca8fdccbbed9b5977ca817687b937b7c2f280755b93',
  'operator/cli.mjs': '771af8479468945b96895920896e84df9d5818cd504f269d3bf3e2aff25b28ce',
  'operator/index.mjs': 'cbbcfe8b751c05c6ed3e858157bb1fe6495f7ab4685c3a57dc7cbc625fd63cb3',
  'operator/verify.mjs': '683aef807194bfcf97d83bbce010095e839218e7242bd722a5c4d9f4339e8033',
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
