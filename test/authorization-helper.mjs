// Creates a recipient authorization signed by a throwaway test authority.
import {generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import bs58 from 'bs58';

export async function createTestAuthorization(serviceWallet, overrides = {}) {
  const {privateKey, publicKey} = generateKeyPairSync('ed25519');
  const authorityKey = bs58.encode(publicKey.export({format: 'der', type: 'spki'}).subarray(-32));
  const payload = Buffer.from(
    JSON.stringify({
      version: 1,
      purpose: 'solsaver-bulk-recipient',
      cluster: 'mainnet',
      serviceWallet,
      notBefore: Date.now() - 60000,
      expiresAt: Date.now() + 3600000,
      maxFeeBps: 1000,
      ...overrides
    })
  );
  const envelope = Buffer.from(
    JSON.stringify({
      payload: payload.toString('base64'),
      signature: sign(null, payload, privateKey).toString('base64')
    })
  );
  const dir = await mkdtemp(join(tmpdir(), 'solsaver-authorization-'));
  const file = join(dir, 'authorization.json');
  await writeFile(file, envelope);
  return {
    envelope,
    authorityKey,
    options: {
      'service-wallet': serviceWallet,
      'recipient-authorization': file,
      'authority-key': authorityKey
    },
    close: () => rm(dir, {recursive: true, force: true})
  };
}
