import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {loadKeypair} from '../cli/solsaver.mjs';

test('a broken keypair file never shows any of its contents in the error', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'solsaver-keypair-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const secret = Array.from({length: 64}, (_, i) => (i * 37) % 256);
  const cases = {
    'truncated.json': JSON.stringify(secret).slice(0, 120),
    'trailing.json': JSON.stringify(secret) + 'SECRETTAIL',
    'short.json': JSON.stringify(secret.slice(0, 63)),
    'bad-byte.json': JSON.stringify([...secret.slice(0, 63), 999]),
    'object.json': JSON.stringify({secretKey: secret})
  };
  for (const [name, body] of Object.entries(cases)) {
    const file = path.join(dir, name);
    await writeFile(file, body);
    await assert.rejects(loadKeypair(file), error => {
      assert.equal(
        error.message,
        'Invalid keypair file. Expected a valid Solana CLI keypair. No transaction was signed.'
      );
      for (const value of [String(secret[5]) + ',' + String(secret[6]), 'SECRETTAIL'])
        assert.equal(error.message.includes(value), false, name);
      assert.equal(error.stack.includes('SECRETTAIL'), false, name);
      return true;
    });
  }
  await assert.rejects(
    loadKeypair(path.join(dir, 'missing.json')),
    /^Error: Keypair file not found: .*missing\.json\. No transaction was signed\.$/
  );
});
