// @ts-check
import {createPublicKey, verify} from 'node:crypto';
import bs58 from 'bs58';
import {validAddress} from './verify.mjs';

// The authority key must be pinned by the operator through an independent channel.
// The signed payload is verified as bytes before its contents are interpreted.
export function verifyRecipientAuthorization(bytes, authorityKey, {cluster, now = Date.now()} = {}) {
  if (!validAddress(authorityKey))
    throw Error('Pass an independently pinned authority key with --authority-key.');
  if (bytes.length > 8192) throw Error('Recipient authorization is too large.');
  let envelope, payload, signature;
  try {
    envelope = JSON.parse(Buffer.from(bytes).toString('utf8'));
    if (typeof envelope.payload !== 'string' || typeof envelope.signature !== 'string') throw Error();
    payload = Buffer.from(envelope.payload, 'base64');
    signature = Buffer.from(envelope.signature, 'base64');
    if (
      payload.toString('base64') !== envelope.payload ||
      signature.toString('base64') !== envelope.signature ||
      signature.length !== 64
    )
      throw Error();
  } catch {
    throw Error('Invalid recipient authorization envelope.');
  }
  const spki = Buffer.concat([
    Buffer.from('302a300506032b6570032100', 'hex'),
    Buffer.from(bs58.decode(authorityKey))
  ]);
  const key = createPublicKey({key: spki, format: 'der', type: 'spki'});
  if (!verify(null, payload, key, signature)) throw Error('Recipient authorization signature is invalid.');
  let authorization;
  try {
    authorization = JSON.parse(payload.toString('utf8'));
  } catch {
    throw Error('Invalid signed recipient authorization.');
  }
  if (
    authorization?.version !== 1 ||
    authorization.purpose !== 'solsaver-bulk-recipient' ||
    authorization.cluster !== cluster ||
    !validAddress(authorization.serviceWallet) ||
    !Number.isSafeInteger(authorization.notBefore) ||
    !Number.isSafeInteger(authorization.expiresAt) ||
    authorization.notBefore > now ||
    authorization.expiresAt <= now ||
    !Number.isSafeInteger(authorization.maxFeeBps) ||
    authorization.maxFeeBps < 0 ||
    authorization.maxFeeBps > 10000
  )
    throw Error('Recipient authorization is invalid, expired, or for a different cluster.');
  return {
    serviceWallet: authorization.serviceWallet,
    maxFeeBps: authorization.maxFeeBps,
    expiresAt: authorization.expiresAt
  };
}
