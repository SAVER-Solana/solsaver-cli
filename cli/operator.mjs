// Source companion. Require a reviewed SDK checkout, never download code at runtime.
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
const pinned = {
  'package.json': 'ce4ac2a56b57b2c1410458796d67310fbe716845728097ffce9f89afd88cb643',
  'index.js': '057baa674732df75cc69d28b15ecb17d10bb9c9481fef8af6e4eba1ce6c212d7',
  'auto.js': '4257c84ac50c41d793c01578c4095d858343fbfb12d524b6ab0f153adacde157',
  'bulk.js': '4f8aea1d6f12ac6854fd3de93937864caf07f740191e414377c0b819d8da7792',
  'eligibility.js': '3f3cdf2ae00526fc9148b13be1aee235cb2ddf4fef3ae0aa00db3be425101fbb',
  'deposits.js': '967c77a1ed8af79cbc4f652889899ef404645d508cdfe94d3026e95d0b05a680',
  'routes.js': '4c7e96d233c9da5c8cbe0307e7c47b12d80cc0a3dceb359eef6a9353499f490d',
  'modules.js': '26cdd71fd8fd1a4746720ef0b6816d33e8c266ff8dfddffdde1d2f0c848edd45',
  'operator/package.json': '4887c93bc4fcc336ef9dd056a89236b48bfff7901b6ecf4a77f3908cef7c84a2',
  'operator/package-lock.json': 'f08009c523fd2bbf8ef68ca8fdccbbed9b5977ca817687b937b7c2f280755b93',
  'operator/cli.mjs': '771af8479468945b96895920896e84df9d5818cd504f269d3bf3e2aff25b28ce',
  'operator/index.mjs': 'a5a23809f28aaa42886945fdaa232489ac7e0040c2fc80283e2a742b96c8b413',
  'operator/verify.mjs': '1798b1b684b14b0831978550a38b994651336ed7fd38384bf898bbeef890bd64',
  'operator/direct.mjs': 'c29e03963cd03a3eef085fa2ed0313d7e9ea6a2dbd0d119b85de4b7628805f59',
  'operator/finds.mjs': 'ae8568674df6cd809c72d54324cb2d1247e41703ee3f4a5bd93e78c5ba637d4b',
  'operator/tokens.mjs': 'cc98f2e0ed5b8a3ab73ad96262bfbc3b53f5002ded6f69a5d9d75eebc57bead1',
  'operator/order-books.mjs': '039abfceabf9a19722673e5455ab02174dd4912cf5a3c88fb4e2b35561a7a30f',
  'operator/save.mjs': 'b2cbd52be1a05feeb74266de75f0940258f225f0a452aa00e19588c4d32a9e8e',
  'operator/kamino.mjs': '0ed1bec3003edbe9309e2bcc8760ad50f626d9c4f0a61ec9f0f0169b6b239d0b',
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
