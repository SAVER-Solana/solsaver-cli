# solsaver-cli

The bulk claim client for [SOLSAVER](https://solsaver.site). It closes empty Solana token
accounts and withdraws excess rent from token accounts for a wallet whose keypair file is on
your own computer, in batches of up to 48 accounts per transaction.

It exists for wallets with hundreds or thousands of accounts (bots, market makers, scripts),
where approving every batch in a browser wallet is impractical. Everyone else can claim on
[solsaver.site](https://solsaver.site) with their wallet as usual.

## Your key never leaves your computer

The client reads your keypair file locally and signs locally. It sends SOLSAVER only signed
transactions, never the key. Before it signs anything, it checks each transaction itself:

- **Exact contents.** It decodes the transaction bytes it is about to sign: the fee payer must be
  your wallet, there may be only your signature, and the only instructions allowed are token
  account closures or excess-rent withdrawals paying **to your wallet**, plus exactly one transfer
  of the service share. Anything else stops it before signing.
- **Against the chain.** It reads every account from the RPC you choose (`--rpc`) and recomputes
  the gross amount, the network fee and the service share, which must stay within the signed rate.
- **Simulation.** It simulates the exact message and compares every balance change.

## Why a compromised website still cannot take your SOL

Where the service share goes, and the highest rate, come from a **recipient authorization**
signed by SOLSAVER's authority key. The authority's public key is in
[`cli/authority.mjs`](cli/authority.mjs) and built into the client:

```
mainnet: 2R9JVSUAtgvVuhmiE1RFN76TAV5Z8g6Sb2UXeBWB3Deq
```

The client accepts a claim only if that key signed the recipient and rate, for mainnet, within
the authorization's validity window. A site or API that tried to name another recipient would
fail that check, and the client would stop before signing.

## Get the client and check it

Every release is built from this repository by GitHub Actions and carries a `SHA256SUMS` file and
a signed [build-provenance attestation](https://docs.github.com/actions/security-for-github-actions/using-artifact-attestations).
Releases are named after the first 12 hex digits of the file's SHA-256.

```sh
curl -fsSLO https://github.com/SAVER-Solana/solsaver-cli/releases/latest/download/solsaver-cli.cjs
curl -fsSLO https://github.com/SAVER-Solana/solsaver-cli/releases/latest/download/SHA256SUMS
shasum -a 256 -c SHA256SUMS
gh attestation verify solsaver-cli.cjs -R SAVER-Solana/solsaver-cli
```

The attestation proves the file was built by this repository's release workflow from a specific
commit. The file is one unminified bundle, so you can also read it.

You can build it yourself (Node.js 20 or newer):

```sh
npm ci
npm run build    # writes dist/solsaver-cli.cjs
```

## Use

Scan your wallet on [solsaver.site](https://solsaver.site). For a large wallet the results offer a
one-command claim with a private job code, valid for 48 hours.

```sh
node solsaver-cli.cjs claim --job <code> --keypair ~/.config/solana/id.json --dry-run
node solsaver-cli.cjs claim --job <code> --keypair ~/.config/solana/id.json
```

The dry run checks one transaction without signing. The claim asks you to type `CLAIM`, then works
through the batches. You can stop at any time and run the same command again; finished batches
are not repeated. At the end it reports which accounts were closed, kept open with their excess
withdrawn, skipped because they changed, or failed, and what to do next.

| Option | Meaning |
| --- | --- |
| `--rpc <url>` | Your own RPC for every check (recommended at this size). Default: public mainnet |
| `--parallel <1-8>` | Transactions in flight at once. Default 4 |
| `--max-fee-percent <n>` | Refuse any service rate above this. Default 10 |
| `--service-wallet <address>` | Pin the recipient yourself as well |
| `--recipient-authorization <file>` | Use a signed authorization file instead of fetching it |
| `--yes` | Skip the `CLAIM` prompt |

`node solsaver-cli.cjs status --job <code>` shows progress.

## Fees

The service share is taken inside each transaction at a volume rate: the normal cleanup rate on
the first 10 SOL recovered and 5% above, never more than the signed maximum. The client shows the
rate before you confirm.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

## Contact

support@solsaver.site
