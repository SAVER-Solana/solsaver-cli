# SOLSAVER CLI — Solana Bulk Token Account Cleanup & SOL Rent Recovery

Open-source Solana CLI for reclaiming SOL from eligible empty token accounts and withdrawing excess rent from existing token accounts. Designed for active traders, trading bots, market makers and developers who manage large wallets using local Solana keypair files.

[Scan your wallet](https://solsaver.site) · [Developer quickstart](https://solsaver.site/developer) · [Bulk recovery guide](https://solsaver.site/guides/solana-bulk-claim-cli) · [Download latest release](https://github.com/SAVER-Solana/solsaver-cli/releases/latest) · [Security policy](SECURITY.md)

## Quick start

Node.js 22+ and the verified [GitHub release](https://github.com/SAVER-Solana/solsaver-cli/releases/latest). Start with a public address. Replace `YOUR_PUBLIC_ADDRESS` below. Scanning is free and needs no keypair.

For a bot or dashboard that needs structured results, use the [SDK scan example](https://github.com/SAVER-Solana/solsaver-sdk#first-scan).

```sh
node solsaver-cli.cjs scan YOUR_PUBLIC_ADDRESS
```

**Preview the first transaction** if you already use a local keypair. This checks the first batch without signing. Never export a seed phrase from a wallet app.

```sh
node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json --dry-run
```

**Start a real claim** only after reviewing the preview. Check the wallet, amounts and fees before confirming.

```sh
node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json
```

`claim --keypair` scans the wallet in that file, shows the amount, the service fee and the number of transactions, and asks you to type `CLAIM` before it signs anything. Each transaction is still decoded, checked against your RPC and simulated before signing (see below). From CLI 1.4.0 this works for any number of accounts, and a job code from the website is only needed to continue a claim started there. On an interrupted claim the private code it printed resumes it: `claim <code> --keypair <file>`. After the token accounts it asks separately about deactivated stake (3% fee), then checks all 44 sources and asks separately about leftover program-deploy buffers (20% fee) and deposits in Save, formerly Solend (3% fee). Run `--help` for every option.

**Bots and market makers:** let it clean up on its own. After one manual claim, run

```sh
node solsaver-cli.cjs claim --keypair /path/bot.json --yes --every 6h --min-net-sol 0.01
```

Every 6 hours it scans the wallet and claims when at least 0.01 SOL would reach you after fees. Each round runs the same checks before signing; a failed check stops it instead of retrying. Use a process manager (systemd, pm2, a container) to keep it running.

The minimum applies to **each transaction**, including the last small batch. A low batch is not signed: a single claim stops there, and the timer leaves it for a later round. Stake and buffers are checked individually and skipped below the minimum. The timer runs sequentially and only includes stake with `--stake`. Buffers, Save and Kamino deposits and old trades require a manual full scan.

Use one host per wallet and persist `~/.solsaver/auto` privately across restarts. The timer saves the private status path and local signature before sending. If submission is uncertain, restart the same timer on the same host. It must see matching settlement and independent RPC finality before another round. A stale `.lock` directory after a crash requires confirming the previous process is gone before removing **only the empty lock directory**. Keep the receipt file. If a receipt expires or fails, stop and reconcile manually before resuming.

Using Phantom, Solflare or a hardware wallet? Claim at [solsaver.site](https://solsaver.site) instead. Never export a private key or seed phrase to use this tool.

## Claim the finds of the full check

From CLI 1.16.0, `claim --keypair` claims the other SOL finds itself. After the token claim it checks all 44 sources, shows each find with its amount and fee, and asks before it signs:

- **Creator fees paid in SOL:** Pump.fun with PumpSwap, LaunchLab, and the creator share of Meteora surplus.
- **Extra SOL:** above an active stake delegation or above the rent of a token mint you control, and unstaked SOL at Marinade.
- **Empty accounts:** Serum and OpenBook, marginfi, Mango, Kamino farms, Jupiter DCA, Jito tips, Pump.fun trading accounts and deactivated lookup tables.

Finds that end something are asked about one kind at a time: nonce accounts, the vote account of a retired validator, Candy Machines, a Magic Eden bidding wallet and wrapped SOL.

For a token creator or a bot, this collects the routine finds on a timer:

```sh
node solsaver-cli.cjs claim --keypair /path/bot.json --yes --finds --every 6h --min-net-sol 0.01
```

## Withdraw deposits from Save (formerly Solend)

Save announced in December 2026 that it is closing. Its website goes offline on 1 March 2027. After that, a deposit can only be withdrawn on chain. From CLI 1.15.0, `claim --keypair` lists your deposits after the full check and asks before it withdraws them:

```sh
node solsaver-cli.cjs scan YOUR_PUBLIC_ADDRESS            # shows the deposits, no key needed
node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json
node solsaver-cli.cjs claim --keypair /path/bot.json --yes --save   # without questions
```

- One transaction per deposit, paid out with its interest in the deposited token. A SOL deposit arrives as wrapped SOL (WSOL), which you can unwrap at solsaver.site at no charge.
- The service fee is 3%, taken from what is paid out. The network fee, and the deposit for a new token account when one is needed, are paid in SOL.
- The client rebuilds the transaction from your deposit as your RPC sees it, compares every byte, simulates it and only then signs. The transaction checks that the receiving account ends with at least its reviewed opening balance plus the quoted net amount. Avoid concurrent activity in that receiving token account while approving.
- Deposits with a loan are not touched. Repay the loan with Save first.
- When most of a pool is lent out, only the free part is paid and the rest stays in Save. Run the command again later.

Save upgraded its program on 28 December 2026. On 1 January 2027 we ran this step against the live program dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real deposits. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

## Withdraw deposits from Kamino

Kamino is open, and a deposit earns until you withdraw it. Many positions were opened years ago and never touched again. From CLI 1.18.0, `claim --keypair` lists your Kamino deposits without a loan after the full check and asks before it withdraws them:

```sh
node solsaver-cli.cjs scan YOUR_PUBLIC_ADDRESS            # shows the deposits, no key needed
node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json
node solsaver-cli.cjs claim --keypair /path/bot.json --yes --kamino   # without questions
```

- One transaction per deposit, paid out with its interest in the deposited token. A SOL deposit arrives as wrapped SOL (WSOL), which you can unwrap at solsaver.site at no charge.
- The service fee is 3%, taken from what is paid out. When the last deposit leaves, Kamino closes the position and its SOL, about 0.024, comes back to you without a service fee.
- The client rebuilds the transaction from your position as your RPC sees it, compares every byte, simulates it and only then signs.
- Deposits with a loan are not touched. Repay the loan at Kamino first.
- When most of a pool is lent out, only the free part is paid and the rest stays at Kamino. A deposit in a pool Kamino has retired must leave first. Run the command again for the rest.
- Farm rewards are separate and stay claimable at Kamino.

On 1 January 2027 we ran this step against the live programs dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real positions. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

## Collect tokens from old Serum and OpenBook trades

A trade on Serum or OpenBook v1 paid out to an account at the market, not to your wallet. A second step, "settle", moved the tokens home, and the sites that offered it are gone. From CLI 1.17.0, `claim --keypair` lists what is still there after the full check and asks before it collects it:

```sh
node solsaver-cli.cjs scan YOUR_PUBLIC_ADDRESS            # shows the tokens, no key needed
node solsaver-cli.cjs claim --keypair ~/.config/solana/id.json
node solsaver-cli.cjs claim --keypair /path/bot.json --yes --trades   # without questions
```

- The service fee is 10%, taken from the tokens that are paid out. Each empty account is then closed in the same run: about 0.023 SOL, with a 20% fee.
- Orders that are still open are cancelled first. Such an account is closed the next time you run the command.
- SOL arrives as wrapped SOL (WSOL), which you can unwrap at solsaver.site at no charge. The network fee, and the deposit for a new token account when one is needed, are paid in SOL.
- The client reads the account and its market from your RPC, rebuilds the transaction, compares every byte, simulates it and only then signs.

On 1 January 2027 we ran this step against the live programs dumped from mainnet, in a local runtime, and let mainnet simulate withdrawals of random real OpenBook v1 accounts. No real funds were moved. The simulation on your RPC runs the live program, and a result that differs is never signed.

## Operator · explicit single-use permissions

The CLI download bundles the SDK 0.29.0 operator. Check all 44 modules offline first.

```sh
node solsaver-cli.cjs operator coverage
```

Two modules support recurring cleanup through the SDK. Nineteen allow one action per explicit grant. The remaining 23 require review or show inventory. Pump.fun, optional PumpSwap and LaunchLab support native SOL payouts. Meteora DBC trading fees support classic SPL pairs. Raydium CPMM creator fees pay in tokens and can require SOL deposits for up to four token accounts. Review both token limits and the separate deposit cap. Eight modules allow conditional rent recovery for OpenBook, Serum, Pump Volume, Marginfi, Mango Markets, Jupiter DCA, Kamino Farms and Jito, and Marinade unstake tickets can be claimed. Save and Kamino deposits have no operator grant: withdraw them with `claim --keypair` (see below). Six paths cover retired lookup tables, deploy buffers, inactive stake, vote accounts of retired validators, nonce accounts and standard wrapped SOL. Each path has different risks. Review the [policy, limits and recovery instructions](https://github.com/SAVER-Solana/solsaver-sdk/blob/6a742d278d71d05fee4fe550bdbd6abb67fa90de/operator/README.md) before connecting a bot. No mainnet qualification yet.

For a preview with an idle bot and a private policy use `node solsaver-cli.cjs operator preview /absolute/private/policy.json`. Preview never signs. A separate execute command requires explicit policy permission. Never retry an unresolved submission with a fresh journal.

For the optional source companion, use this CLI repository on a POSIX host with Node 22+ and a pinned SDK checkout

```sh
git clone https://github.com/SAVER-Solana/solsaver-sdk.git ../solsaver-sdk
git -C ../solsaver-sdk checkout --detach 6a742d278d71d05fee4fe550bdbd6abb67fa90de
export SOLSAVER_SDK_ROOT="$(cd ../solsaver-sdk && pwd)"
npm ci --prefix "$SOLSAVER_SDK_ROOT/operator" --ignore-scripts
npm test --prefix "$SOLSAVER_SDK_ROOT/operator"
node cli/operator.mjs coverage
```

Coverage needs no credentials. For a private quote configure the adapter and environment in the guide, then run `node cli/operator.mjs preview /absolute/private/policy.json`. Keep execute disabled for previews. Use only the matched SDK checkout for shared journals.

## What it does

- Close eligible empty Solana token accounts and recover their rent deposits.
- Withdraw supported excess rent while keeping the token account open.
- Process hundreds or thousands of accounts in batches of up to 48 accounts per transaction, subject to transaction limits.
- Verify each transaction independently against your chosen Solana RPC, simulate it and sign locally.
- Resume interrupted recovery jobs and report results as JSON for automation.
- Withdraw deactivated stake (3% fee), claim creator fees, extra SOL and empty app accounts (3-20% fee), and close leftover program-deploy buffers (20% fee) from the same wallet, each after its own question.

This CLI can scan, quote and claim on its own (`claim --keypair`), or continue a bulk job started on the [SOLSAVER website](https://solsaver.site). Scanning is free. Besides token accounts, `claim --keypair` withdraws deactivated stake and closes leftover program-deploy buffers and withdraws Save deposits. It also claims the other SOL finds of the full check, such as creator fees and nonce accounts. What needs a wallet app (fees paid in tokens, liquidity positions, NFTs and burns) is listed for review on the website.

Use the CLI with an existing local keypair file on a trusted computer. If you use a browser wallet or hardware wallet, use the website's wallet approval flow. Never export a private key or seed phrase to use this tool.

## Full scans from CLI 1.2.0

Use Node.js 22+ and the verified GitHub release. Start with a public address. No keypair is needed.

```sh
node solsaver-cli.cjs modules
node solsaver-cli.cjs scan --wallet PUBLIC_ADDRESS
node solsaver-cli.cjs scan --wallet PUBLIC_ADDRESS --review
node solsaver-cli.cjs scan --wallet PUBLIC_ADDRESS --quote --max-fee-percent 10 --min-net-lamports 1000000
```

The shared SDK requests all 44 modules, history and nonce checks. An interactive scan may ask you to open a private link for human verification. Approved bots can set SOLSAVER_INTEGRATION_KEY in their server secret store. Use `--json` for a count-only report with no review link, wallet address or job code. A partial scan exits 2 and creates neither a review link nor a quote. A required human check without a private terminal exits 1.

- `inventory` means inspect a holding. `owner-review` means check eligibility with the owner. Neither means a payout is available. Counts can overlap.
- `--review` prints a private, short-lived link to the same report. When the owner connects the scanned wallet there, it opens Claim all with the routine claims it groups. Other findings, such as nonce accounts, burns and fees paid in tokens, keep their own review button in the same report. Every transaction is approved in the wallet. Use it only in a private terminal without session logging.
- `--quote` creates a job only for eligible cleanup and prints the sensitive job code on the terminal. It never signs. The example sets a 10% service fee ceiling and an estimated minimum net of 0.001 SOL. Use your own limits. The minimum applies to the estimate, not final proceeds. Run the dry run below before separately approving execution. Apply the same or a stricter fee cap to the claim command.

## Your key never leaves your computer

The client reads your keypair file locally and signs locally. It sends SOLSAVER only signed
transactions, never the key. Before it signs anything, it checks each transaction itself:

- **Exact contents.** It decodes the transaction bytes it is about to sign: the fee payer must be
  your wallet, there may be only your signature, and the only instructions allowed are token
  account closures or excess-rent withdrawals paying **to your wallet**, plus exactly one transfer
  of the service share. Anything else stops it before signing. The stake and buffer steps rebuild
  their own transactions the same way: only the stake withdrawal or the loader's buffer close,
  paying to your wallet, plus one service-share transfer. The step for other finds allows only the one
  claim it rebuilt from your RPC, paid to your wallet, plus one service-share transfer. The Save and Kamino steps allow only the withdrawal
  of your own deposit to your own token account, plus one service-share transfer in that token. The step for old
  trades allows only cancelling your own orders and settling your own account to your own token accounts, plus one
  service-share transfer per token.
- **Against the chain.** It reads every account from the RPC you choose (`--rpc`) and recomputes
  the gross amount, the network fee and the service share, which must stay within the signed rate.
- **Simulation.** It simulates the exact message and compares every balance change.

## What the client protects against

Where the service share goes, and the highest rate, come from a **recipient authorization**
signed by SOLSAVER's authority key. The authority's public key is in
[`cli/authority.mjs`](cli/authority.mjs) and built into the client:

```
mainnet: 2R9JVSUAtgvVuhmiE1RFN76TAV5Z8g6Sb2UXeBWB3Deq
```

The client accepts a claim only if that key signed the recipient and rate, for mainnet, within the
authorization's validity window. If the SOLSAVER site or API were compromised and named another
recipient, a higher rate or a different transaction, the client would stop before signing.

This holds as long as you run an authentic client. Download it from this repository's releases
and check it as below, or build it yourself, before you point it at a valuable keypair.

The [tests](test/client.test.mjs) run on every release. They feed the client real transactions
built by SOLSAVER's server and check that it refuses a service share sent to another wallet, a
second transfer, rent paid to another wallet, accounts outside the batch, other programs, an
excessive priority fee, a share above the rate, accounts that still hold tokens or belong to
someone else, a simulation that differs from the verified recovery, an authorization signed by
another key, expired or for another cluster, and a key other than the built-in one.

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

On Windows (PowerShell):

```powershell
Invoke-WebRequest https://github.com/SAVER-Solana/solsaver-cli/releases/latest/download/solsaver-cli.cjs -OutFile solsaver-cli.cjs
Invoke-WebRequest https://github.com/SAVER-Solana/solsaver-cli/releases/latest/download/SHA256SUMS -OutFile SHA256SUMS
(Get-FileHash solsaver-cli.cjs -Algorithm SHA256).Hash.ToLower()   # compare with SHA256SUMS
```

The attestation proves the file was built by this repository's release workflow from a specific
commit. The file is one unminified bundle, so you can also read it.

You can build it yourself (Node.js 22 or newer):

```sh
npm ci
npm run build    # writes dist/solsaver-cli.cjs
```

## Use

Before cleanup, pause automated trading if appropriate and check whether your strategies depend on keeping particular empty token accounts open. Have enough SOL for network fees. Bulk recovery does not include a fee advance.

The simplest way is `claim --keypair` (see Quick start): it scans the wallet in the file and quotes
it, for any number of accounts. Add `--every 6h --min-net-sol 0.01 --yes` to repeat on its own.

To continue a claim started on [solsaver.site](https://solsaver.site): for a large wallet the
results offer a one-command claim with a private job code, valid for 48 hours.

```sh
node solsaver-cli.cjs claim <code> --keypair ~/.config/solana/id.json --dry-run && \
  node solsaver-cli.cjs claim <code> --keypair ~/.config/solana/id.json
```

The page gives you the same as one line for macOS / Linux and one for Windows PowerShell, each of
which downloads the client, checks its SHA-256 and runs the dry run before the claim, stopping at
the first failure.

The dry run checks one transaction without signing. The claim asks you to type `CLAIM`, then works
through the batches. You can stop at any time and run the same command again; finished batches
are not repeated. At the end it reports which accounts were closed, kept open with their excess
withdrawn, skipped because they changed, or failed, and what to do next.

| Option | Meaning |
| --- | --- |
| `--rpc <url>` | Your own RPC for every check (recommended at this size). Default: public mainnet |
| `--parallel <1-8>` | Transactions in flight at once. Default 4 |
| `--max-fee-percent <n>` | Refuse any service rate above this. Default 10 (20 for finds of the full check and deploy buffers, which show their own rate). At most two decimal places, no rounding |
| `--service-wallet <address>` | Pin the recipient yourself as well |
| `--recipient-authorization <file>` | Use a signed authorization file instead of fetching it |
| `--yes` | Skip the `CLAIM` prompt for token accounts. Everything else is left alone unless you name it |
| `--stake` | With `--yes`: also withdraw deactivated stake (3% fee) |
| `--finds` | With `--yes`: also claim creator fees, extra SOL and empty app accounts from the full check (3-20% fee, shown per find). Works with `--every 6h` or longer. Finds that end something, such as nonce accounts, are never claimed without your own answer |
| `--buffers` | With `--yes`: also close leftover program-deploy buffers (20% fee). Buffers used in the last 7 days are skipped |
| `--save` | With `--yes`: also withdraw deposits in Save (3% fee) |
| `--kamino` | With `--yes`: also withdraw deposits at Kamino without a loan (3% fee) |
| `--trades` | With `--yes`: also collect tokens from old trades on Serum and OpenBook v1 (10% fee) and close the empty accounts (20% fee) |
| `--every <10m-30d>` | Repeat the claim on this interval (needs `--yes`). A failed security check stops it |
| `--min-net-sol <SOL>` | Minimum net per transaction after fees, including resumed jobs, stake, finds and buffers. Save and Kamino deposits and old trades pay out in tokens and are not included |
| `--json` | Print one JSON result on stdout (progress goes to stderr), for scripts and monitoring |

The RPC URL can also come from the `SOLSAVER_RPC` environment variable. Only its host is ever
printed, so an API key in the URL does not end up in logs or screenshots.

### Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Finished and verified, or a dry run that passed |
| 1 | Technical error (network, RPC, file) |
| 2 | Finished with accounts left: some failed three times or changed and were skipped |
| 3 | Work still open or awaiting reconciliation: run the same command again later |
| 4 | Refused by a security check before signing |

`node solsaver-cli.cjs status <code>` shows progress. Use `--json` for automation. A timeout can leave a transaction pending. Check status before retrying.

## Fees

**Simple, transparent pricing.** The more SOL you recover, the lower your effective fee.

- 10% on the first 10 SOL recovered.
- 5% on the portion above 10 SOL.
- Deactivated stake, extra SOL on active stake and unstaked SOL: 3%. Creator fees, empty app accounts, nonce accounts and program-deploy buffers: 20%. Pump.fun trading accounts and retired vote accounts: 10%. Deposits in Save and Kamino: 3%. Tokens from old Serum and OpenBook trades: 10%. Unwrapping wrapped SOL: free.
- Free scanning.
- No upfront payment: the fee is taken inside each claim transaction.

| SOL recovered | Service fee | You receive |
| --- | --- | --- |
| 1 SOL | 0.10 SOL | 0.90 SOL |
| 10 SOL | 1 SOL | 9 SOL |
| 20 SOL | 1.50 SOL | 18.50 SOL |
| 50 SOL | 3 SOL | 47 SOL |
| 100 SOL | 5.50 SOL | 94.50 SOL |
| 1,000 SOL | 50.50 SOL | 949.50 SOL |

Illustrative token clean-up examples, before network fees (5,000 lamports per transaction plus any
priority fee). Your claim gets one overall rate from the scan's estimate, rounded down to whole
hundredths of a percent in your favour; each transaction pays its network fee first and the service
fee is that rate of the rest. The exact calculation is in [cli/pricing.mjs](cli/pricing.mjs), the
same code the service uses.

Before you confirm, the client shows the pricing, the service fee and its overall rate, the network
fees and what you receive. It refuses any rate above `--max-fee-percent` (default 10) or above the
maximum in the signed recipient authorization. Claiming in the browser on solsaver.site uses the
standard website rates instead, without a volume discount.

## More

[SECURITY.md](SECURITY.md) · [CHANGELOG.md](CHANGELOG.md)

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).

## Contact

[support@solsaver.site](mailto:support@solsaver.site) · [X](https://x.com/solana_saver) · [Telegram](https://t.me/SOLSAVERcommunity)

CLI 1.11.1 uses the shared discovery rules in `cli/eligibility.mjs` for module reports.
An owner review is a prompt to inspect a finding. It does not authorize an automatic claim.
Incomplete scans stay on hold. The bundled SDK version is 0.29.0.
