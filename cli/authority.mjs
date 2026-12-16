// @ts-check
/**
 * Public keys that sign SOLSAVER's bulk recipient authorization, one per cluster.
 *
 * They are published here, in the open-source repository, and compiled into the
 * command-line client. The client therefore checks the service wallet and the
 * maximum service rate against a key it already holds, so a compromised website
 * or API cannot redirect a customer's SOL. Only the public key is ever stored here.
 * An empty entry means bulk claims are not authorized on that cluster.
 */
export const BULK_AUTHORITY_KEYS = Object.freeze({
  mainnet: '2R9JVSUAtgvVuhmiE1RFN76TAV5Z8g6Sb2UXeBWB3Deq',
  devnet: ''
});
