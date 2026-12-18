// @ts-check
/**
 * Bulk claim pricing: the one source of truth for the server's rate, the website's examples and
 * calculator, and this client's confirmation screen.
 *
 * The normal clean-up rate applies to the first `stepLamports` recovered and `aboveBps` to the
 * rest. That gives one blended rate for the job, rounded down to whole basis points (in the
 * customer's favour). Each transaction pays its network fee first; the service share is the
 * blended rate of what is left, rounded down to whole lamports.
 */

export const LAMPORTS_PER_SOL = 1_000_000_000;
/** Defaults; the server's configuration (BULK_FEE_STEP_SOL, BULK_FEE_ABOVE_PERCENT) can change them. */
export const DEFAULT_BULK_PRICING = Object.freeze({stepLamports: 10 * LAMPORTS_PER_SOL, aboveBps: 500});
/** The examples shown on the website and in the client's documentation, in SOL. */
export const BULK_EXAMPLES_SOL = Object.freeze([1, 10, 20, 50, 100, 1000]);

/**
 * The blended rate for a job of `grossLamports`, in basis points.
 * @param {number} grossLamports
 * @param {number} baseBps the normal clean-up rate
 * @param {{stepLamports?: number, aboveBps?: number}} [pricing]
 */
export function blendedBps(grossLamports, baseBps, pricing = {}) {
  const step = pricing.stepLamports ?? DEFAULT_BULK_PRICING.stepLamports,
    above = Math.min(baseBps, pricing.aboveBps ?? DEFAULT_BULK_PRICING.aboveBps);
  if (!Number.isSafeInteger(grossLamports) || grossLamports <= step) return baseBps;
  const blended = Math.floor((step * baseBps + (grossLamports - step) * above) / grossLamports);
  return Math.max(0, Math.min(baseBps, blended));
}

/**
 * What a customer pays and receives for a bulk claim of `grossLamports`.
 * @param {number} grossLamports
 * @param {{baseBps: number, stepLamports?: number, aboveBps?: number, networkFeeLamports?: number}} options
 */
export function bulkQuote(grossLamports, {baseBps, stepLamports, aboveBps, networkFeeLamports = 0}) {
  if (!Number.isSafeInteger(grossLamports) || grossLamports < 0) throw new RangeError('Invalid amount.');
  const bps = blendedBps(grossLamports, baseBps, {stepLamports, aboveBps}),
    network = Math.min(Math.max(0, Math.floor(networkFeeLamports)), grossLamports),
    serviceLamports = Number((BigInt(grossLamports - network) * BigInt(bps)) / 10000n);
  return {
    grossLamports,
    bps,
    networkFeeLamports: network,
    serviceLamports,
    netLamports: grossLamports - network - serviceLamports
  };
}

/** @param {number} lamports @param {number} [digits] SOL with up to `digits` decimals, no trailing zeros */
export function formatSol(lamports, digits = 9) {
  const sol = lamports / LAMPORTS_PER_SOL;
  return sol.toLocaleString('en-US', {minimumFractionDigits: 0, maximumFractionDigits: digits});
}
/** @param {number} bps e.g. 750 -> "7.5%" */
export function formatPercent(bps) {
  return (bps / 100).toLocaleString('en-US', {maximumFractionDigits: 2}) + '%';
}
/**
 * The pricing in one plain sentence, e.g. "10% on the first 10 SOL recovered, 5% on the part above".
 * @param {number} baseBps @param {{stepLamports?: number, aboveBps?: number}} [pricing]
 */
export function pricingSentence(baseBps, pricing = {}) {
  const step = pricing.stepLamports ?? DEFAULT_BULK_PRICING.stepLamports,
    above = Math.min(baseBps, pricing.aboveBps ?? DEFAULT_BULK_PRICING.aboveBps);
  if (step <= 0) return formatPercent(above) + ' of what you recover';
  if (above === baseBps) return formatPercent(baseBps) + ' of what you recover';
  return (
    formatPercent(baseBps) +
    ' on the first ' +
    formatSol(step) +
    ' SOL recovered, ' +
    formatPercent(above) +
    ' on the part above'
  );
}
