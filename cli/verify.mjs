// @ts-check
/**
 * Independent check of a bulk claim transaction before the operator signs it. It trusts nothing
 * from SOLSAVER: the instructions are decoded from the exact bytes to be signed, and every account
 * balance and owner is read from the operator's own RPC.
 */
import {
  getTransactionDecoder,
  getCompiledTransactionMessageDecoder,
  getInstructionsFromCompiledTransactionMessage
} from '@solana/kit';

export const TOKEN_PROGRAMS = new Set([
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
]);
export const SYSTEM_PROGRAM = '11111111111111111111111111111111';
const CLOSE_ACCOUNT = 9,
  WITHDRAW_EXCESS = 38,
  TRANSFER = 2;
// Highest priority fee and compute limit a bulk transaction may ask the operator to pay for.
export const MAX_PRIORITY_LAMPORTS = 100_000n;
export const MAX_COMPUTE_UNITS = 1_400_000;

export class VerifyError extends Error {}
const fail = (/** @type {string} */ message) => {
  throw new VerifyError(message);
};

// Require a canonical 32-byte Solana public key without loading a signing key.
export function validAddress(value) {
  if (typeof value !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) return false;
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const c of value) n = n * 58n + BigInt(alphabet.indexOf(c));
  const leading = value.match(/^1*/)[0].length;
  return leading + (n ? Math.ceil(n.toString(16).length / 2) : 0) === 32;
}

/**
 * Decodes and checks the unsigned v1 transaction of one bulk plan.
 * @param {Uint8Array} wire unsigned transaction bytes from the plan
 * @param {{operator: string, serviceWallet: string, kind: string, accounts: string[]}} expected
 * @returns {{closes: string[], excess: string[], serviceLamports: bigint, priorityLamports: bigint}}
 */
export function decodePlan(wire, expected) {
  const tx = getTransactionDecoder().decode(wire);
  const message = getCompiledTransactionMessageDecoder().decode(tx.messageBytes);
  if (/** @type {any} */ (message).version !== 1) fail('Expected a version 1 transaction.');
  if (message.staticAccounts[0] !== expected.operator) fail('The fee payer is not your wallet.');
  if (message.header.numSignerAccounts !== 1) fail('The transaction asks for more than your signature.');
  const config = /** @type {any} */ (message).configValues || [],
    mask = /** @type {any} */ (message).configMask ?? 0;
  if (mask & ~31) fail('Unknown transaction configuration.');
  // SIMD-0385 config mask: bits 0-1 priority fee (u64 lamports), bit 2 compute unit limit, bit 3
  // loaded account data size, bit 4 heap size. Values follow in mask order.
  let priorityLamports = 0n,
    slot = 0;
  if ((mask & 3) === 3) priorityLamports = BigInt(config[slot++]?.value ?? 0);
  else if (mask & 3) fail('Malformed priority fee configuration.');
  if (mask & 4 && Number(config[slot]?.value ?? 0) > MAX_COMPUTE_UNITS) fail('Compute limit too high.');
  if (priorityLamports > MAX_PRIORITY_LAMPORTS)
    fail('Priority fee above ' + MAX_PRIORITY_LAMPORTS + ' lamports.');
  const allowed = new Set(expected.accounts),
    closes = [],
    excess = [];
  let serviceLamports = null;
  for (const ix of getInstructionsFromCompiledTransactionMessage(message)) {
    const program = ix.programAddress,
      data = Buffer.from(ix.data ?? []),
      keys = (ix.accounts ?? []).map(a => a.address);
    if (TOKEN_PROGRAMS.has(program)) {
      if (data.length !== 1 || ![CLOSE_ACCOUNT, WITHDRAW_EXCESS].includes(data[0]))
        fail('Unexpected token instruction.');
      const [source, destination, authority] = keys;
      if (keys.length !== 3 || destination !== expected.operator || authority !== expected.operator)
        fail('A token instruction does not pay back to your wallet.');
      if (!allowed.has(source)) fail('A token instruction touches an account outside this batch.');
      if (closes.includes(source) || excess.includes(source)) fail('An account appears twice.');
      if (data[0] === CLOSE_ACCOUNT && expected.kind !== 'token') fail('Closing is not part of this batch.');
      if (data[0] === WITHDRAW_EXCESS && expected.kind !== 'token-excess')
        fail('Excess withdrawal is not part of this batch.');
      (data[0] === CLOSE_ACCOUNT ? closes : excess).push(source);
      continue;
    }
    if (program === SYSTEM_PROGRAM) {
      if (serviceLamports !== null) fail('More than one SOL transfer.');
      if (data.length !== 12 || data.readUInt32LE(0) !== TRANSFER) fail('Unexpected System instruction.');
      if (keys.length !== 2 || keys[0] !== expected.operator || keys[1] !== expected.serviceWallet)
        fail('The SOL transfer does not go from your wallet to the SOLSAVER service wallet.');
      serviceLamports = data.readBigUInt64LE(4);
      continue;
    }
    fail('Unexpected program in the transaction: ' + program);
  }
  if (closes.length + excess.length !== allowed.size)
    fail('The transaction does not cover exactly this batch.');
  return {closes, excess, serviceLamports: serviceLamports ?? 0n, priorityLamports};
}

/**
 * Reads the batch accounts from the operator's RPC and bounds the service share by what the
 * accounts actually hold.
 * @param {{closes: string[], excess: string[], serviceLamports: bigint}} decoded
 * @param {{operator: string, serviceFeeBps: number}} expected
 * @param {(method: string, params: any[]) => Promise<any>} rpc
 * @param {Map<number, number>} [rentCache]
 */
export async function verifyAgainstChain(decoded, expected, rpc, rentCache = new Map()) {
  const keys = [...decoded.closes, ...decoded.excess];
  const result = await rpc('getMultipleAccounts', [keys, {encoding: 'base64', commitment: 'confirmed'}]);
  const infos = result?.value;
  if (!Array.isArray(infos) || infos.length !== keys.length)
    fail('Your RPC returned an incomplete account list.');
  let gross = 0n;
  for (const [i, info] of infos.entries()) {
    if (!info) fail('Account ' + keys[i] + ' no longer exists.');
    if (!TOKEN_PROGRAMS.has(info.owner)) fail('Account ' + keys[i] + ' is not a token account.');
    const data = Buffer.from(info.data[0], 'base64');
    if (data.length < 165) fail('Account ' + keys[i] + ' is not a token account.');
    const owner = encodeBase58(data.subarray(32, 64));
    if (owner !== expected.operator) fail('Account ' + keys[i] + ' is not owned by your wallet.');
    if (!Number.isSafeInteger(info.lamports) || info.lamports < 0) fail('Invalid account balance.');
    const lamports = BigInt(info.lamports);
    if (i < decoded.closes.length) {
      if (data.readBigUInt64LE(64) !== 0n) fail('Account ' + keys[i] + ' still holds tokens.');
      gross += lamports;
    } else {
      if (!rentCache.has(data.length))
        rentCache.set(data.length, Number(await rpc('getMinimumBalanceForRentExemption', [data.length])));
      const excess = lamports - BigInt(rentCache.get(data.length) ?? 0);
      if (excess <= 0n) fail('Account ' + keys[i] + ' has no excess SOL.');
      gross += excess;
    }
  }
  const ceiling = (gross * BigInt(expected.serviceFeeBps)) / 10000n;
  if (decoded.serviceLamports > ceiling)
    fail(
      'Service share ' +
        decoded.serviceLamports +
        ' lamports is above ' +
        expected.serviceFeeBps / 100 +
        '% of the ' +
        gross +
        ' lamports these accounts hold.'
    );
  return {grossLamports: gross, serviceLamports: decoded.serviceLamports, keys, infos};
}

// The wallet and service changes come from the simulation's own balances before and after, read in
// one call. Comparing with a balance read in an earlier call breaks when another transaction (one of
// this claim's own parallel batches, or another customer's fee) lands in between. An RPC that does
// not report them falls back to that earlier read.
function balanceChange(value, messageBytes, expected, before, after) {
  const pre = value?.preBalances,
    post = value?.postBalances;
  if (Array.isArray(pre) && Array.isArray(post) && pre.length === post.length) {
    let keys = [];
    try {
      keys = getCompiledTransactionMessageDecoder().decode(messageBytes).staticAccounts.map(String);
    } catch {
      // An undecodable message matches nothing below.
    }
    const at = (/** @type {string} */ key) => {
      const i = keys.indexOf(key);
      return i >= 0 &&
        keys.length <= pre.length &&
        Number.isSafeInteger(pre[i]) &&
        Number.isSafeInteger(post[i])
        ? BigInt(post[i]) - BigInt(pre[i])
        : null;
    };
    return {operator: at(expected.operator), service: at(expected.serviceWallet)};
  }
  return {
    operator: after?.[0] ? BigInt(after[0].lamports) - BigInt(before[0].lamports) : null,
    service: after?.[1] ? BigInt(after[1].lamports) - BigInt(before[1].lamports) : null
  };
}

// Simulate the exact unsigned message on the operator's RPC before signing. The server performs
// its own signature-verifying simulation again before broadcast.
export async function verifySimulation(wire, decoded, checked, expected, rpc) {
  const tx = getTransactionDecoder().decode(wire);
  const quote = (
    await rpc('getFeeForMessage', [
      Buffer.from(tx.messageBytes).toString('base64'),
      {commitment: 'confirmed'}
    ])
  )?.value;
  if (
    !Number.isSafeInteger(quote) ||
    quote < 0 ||
    BigInt(quote) < decoded.priorityLamports ||
    BigInt(quote) - decoded.priorityLamports > 5000n ||
    quote > 105000
  )
    fail('The network fee is unavailable or exceeds the local limit.');
  const fee = BigInt(quote),
    gross = checked.grossLamports;
  if (
    gross <= fee + decoded.serviceLamports ||
    decoded.serviceLamports > ((gross - fee) * BigInt(expected.serviceFeeBps)) / 10000n
  )
    fail('The recovery is unprofitable or the service fee exceeds the authorized rate after network fees.');
  const addresses = [expected.operator, expected.serviceWallet, ...checked.keys];
  const before = await rpc('getMultipleAccounts', [addresses, {encoding: 'base64', commitment: 'confirmed'}]);
  if (
    !Array.isArray(before?.value) ||
    before.value.length !== addresses.length ||
    !before.value[0] ||
    !before.value[1] ||
    checked.infos.some((info, i) => {
      const current = before.value[i + 2];
      return (
        !current ||
        current.owner !== info.owner ||
        current.lamports !== info.lamports ||
        current.data?.[0] !== info.data?.[0]
      );
    })
  )
    fail('Account state changed during verification.');
  const result = await rpc('simulateTransaction', [
    Buffer.from(wire).toString('base64'),
    {
      encoding: 'base64',
      commitment: 'confirmed',
      minContextSlot: before.context.slot,
      sigVerify: false,
      replaceRecentBlockhash: false,
      accounts: {encoding: 'base64', addresses}
    }
  ]);
  const after = result?.value?.accounts;
  const change = balanceChange(result?.value, tx.messageBytes, expected, before.value, after);
  if (
    result?.value?.err !== null ||
    !Array.isArray(after) ||
    after.length !== addresses.length ||
    !after[0] ||
    !after[1] ||
    change.operator !== gross - fee - decoded.serviceLamports ||
    change.service !== decoded.serviceLamports ||
    checked.keys.some((key, i) => {
      const next = after[i + 2],
        original = before.value[i + 2];
      if (i < decoded.closes.length) return !!next?.lamports;
      return (
        !next ||
        next.owner !== original.owner ||
        next.data?.[0] !== original.data?.[0] ||
        BigInt(original.lamports) - BigInt(next.lamports) <= 0n
      );
    })
  )
    fail('Simulation does not match the authorized recovery.');
  const actualGross = checked.keys.reduce(
    (sum, _, i) => sum + BigInt(before.value[i + 2].lamports) - BigInt(after[i + 2]?.lamports || 0),
    0n
  );
  if (actualGross !== gross) fail('Simulated source withdrawals differ from the verified gross.');
  return {networkFeeLamports: fee};
}

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** @param {Uint8Array} bytes */
export function encodeBase58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let out = '';
  while (value > 0n) {
    out = ALPHABET[Number(value % 58n)] + out;
    value /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    out = '1' + out;
  }
  return out;
}
