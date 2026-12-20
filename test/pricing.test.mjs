import {test} from 'node:test';
import assert from 'node:assert/strict';
import {BULK_EXAMPLES_SOL, blendedBps, bulkQuote, LAMPORTS_PER_SOL} from '../cli/pricing.mjs';
import {feeLines} from '../cli/solsaver.mjs';

const SOL = LAMPORTS_PER_SOL;

test('the README examples are exactly what the pricing code charges', () => {
  assert.deepEqual(
    BULK_EXAMPLES_SOL.map(amount => {
      const q = bulkQuote(amount * SOL, {baseBps: 1000});
      return [amount, q.serviceLamports / SOL, q.netLamports / SOL];
    }),
    [
      [1, 0.1, 0.9],
      [10, 1, 9],
      [20, 1.5, 18.5],
      [50, 3, 47],
      [100, 5.5, 94.5],
      [1000, 50.5, 949.5]
    ]
  );
});

test('10% up to 10 SOL, then a blended rate rounded down in your favour', () => {
  assert.equal(blendedBps(10 * SOL, 1000), 1000);
  assert.equal(blendedBps(10 * SOL + 1, 1000), 999);
  assert.equal(blendedBps(13 * SOL, 1000), 884);
  assert.equal(blendedBps(100 * SOL, 1000, {aboveBps: 5000}), 1000);
});

test('the confirmation screen shows the rule, the fee, network fees and what you receive', () => {
  assert.deepEqual(
    feeLines({
      estimate: {grossLamports: 20 * SOL},
      serviceFeeBps: 750,
      standardFeeBps: 1000,
      batches: 10,
      pricing: {stepLamports: 10 * SOL, aboveBps: 500}
    }),
    [
      'Pricing:       10% on the first 10 SOL recovered, 5% on the part above',
      'Service fee:   about 1.49999625 SOL (7.5% overall, standard 10%), taken inside each transaction',
      'Network fees:  about 0.000050 SOL (5000 lamports per transaction, plus any priority fee)',
      'You receive:   about 18.49995375 SOL'
    ]
  );
});
