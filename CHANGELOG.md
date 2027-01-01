# Changelog

Releases are named `cli-` plus the first 12 hex digits of the file's SHA-256.

## 1.18.0

- `claim --keypair` withdraws deposits at Kamino that have no loan, paid to your own wallet with their interest. It shows each deposit with the 3% fee and what you receive, and asks first. When the last deposit leaves, the SOL in the position comes back too, without a service fee. With `--yes`, add `--kamino`.
- `scan` shows those deposits.
- Bundles SDK 0.29.0, which rebuilds, compares and simulates each claim on your own RPC. The checks for the token claim, stake, finds, buffers, Save and old trades are unchanged.

## 1.17.0

- `claim --keypair` collects tokens that old trades on Serum and OpenBook v1 left at the market, and closes the empty accounts in the same run. It shows each account with the fee and what you receive, and asks first. With `--yes`, add `--trades`.
- `scan` shows those tokens.
- Claims that pay out in tokens now share one module, `cli/deposits.mjs`. The Save step works as before.
- Bundles SDK 0.28.0, which rebuilds, compares and simulates each claim on your own RPC. The checks for the token claim, stake, finds and buffers are unchanged.

## 1.16.0

- `claim --keypair` claims the other SOL finds of the full check itself: creator fees, extra SOL, empty app accounts, and, each after its own question, nonce accounts, retired vote accounts, Candy Machines, Magic Eden bidding wallets and wrapped SOL. Each find is shown with its amount and fee first.
- `--yes --finds` claims the routine finds without asking, also with `--every 6h` or longer. Finds that end something always need your own answer.
- `scan` shows how much the wallet file can claim besides token accounts.
- Bundles SDK 0.27.0, which rebuilds, compares and simulates each claim on your own RPC. The checks for the token claim, stake, buffers and Save are unchanged.

## 1.15.1

- SDK 0.25.1 verifies the signature on each direct withdrawal status check and stops on pending submissions.
- Keep the last known outcome on reporting failures. Stop before Save if the buffer step fails.

## 1.15.0

- `claim --keypair` can withdraw deposits from Save (formerly Solend), which is closing. Its website goes offline on 1 March 2027. After the full check it lists each deposit with the 3% fee and what you receive, and asks before it signs. With `--yes`, add `--save`.
- `scan` shows Save deposits that can be withdrawn.
- Bundles SDK 0.25.0, which rebuilds, compares and simulates each Save withdrawal on your own RPC.
- The checks before signing for the token claim, the stake step and the buffer step are unchanged.

## 1.14.2

- Bundles SDK 0.24.3. Auto Recovery keeps the journal open when a finality response has the wrong request ID or the job status is unknown.
- Updates the source checksums for the SDK operator.

## 1.14.1

- `claim --every` with `--min-net-sol` no longer ends when a small last transaction is below your minimum. That transaction is not signed and the timer continues with the next round. Every failed security check still stops the timer.
- Bundles SDK 0.24.1: a short network failure no longer ends a scan that is already running.
- Nothing in the checks before signing changed.

## 1.14.0

- Bundles SDK 0.24.0. A full scan now checks 44 sources: empty Mango Markets accounts (Mango has stopped trading) and Marinade unstake tickets that were never claimed. Both open in the private Claim all link.
- `operator` adds two single-use grants: `mango-close` for Mango accounts with nothing in use, and `marinade-claim` for tickets at least two epochs old (at most 3%). Both are rebuilt and checked locally before signing, like the other grants.
- Nothing in the checks before signing changed for the token claim, the stake step or the buffer step.

## 1.13.0

- `scan --review` and the link after a claim now open Claim all on solsaver.site once you connect the scanned wallet there, after a complete full check. Other findings keep their own review button in the same report. Each transaction is still reviewed and approved in your wallet. The link carries no accounts.
- Bundles SDK 0.23.0, which includes the SDK 0.22.0 operator paths for LaunchLab SOL, PumpSwap and Meteora DBC creator payouts (single-use grants only).
- Nothing in the checks before signing changed for the token claim, the stake step or the buffer step.

## 1.10.1

Small fixes to the buffer step from 1.10.0:

- If the signed recipient authorization does not allow the 20% rate yet, the buffers are listed as skipped (`RATE_NOT_AUTHORIZED`) and the exit code is 2, so a script sees they are still there. Before, it ended with 0.
- In `--json`, an error in the buffer step is reported as `bufferError`, no longer as `stakeError`.
- One buffer is "it", not "them", in the question.
- Nothing in the checks before signing changed.

## 1.10.0

One new step:

- After the full check, `claim --keypair` offers to close the wallet's leftover program-deploy buffers (left by a failed or cancelled `solana program deploy`). It shows the amount, the 20% service fee and what reaches the wallet, says that closing is permanent, and asks you to type `CLAIM`. Unattended runs close buffers only with `--buffers` together with `--yes`; `--yes` alone leaves them.
- A buffer used in the last 7 days, or one your RPC has no history for, is left alone and the client says why. A deployed program is never touched: each transaction is rebuilt and checked on your computer (loader owner, buffer state, your wallet as its authority, the loader's Close instruction, the fee only to the signed recipient) and simulated before signing.
- `--max-fee-percent` still holds: below 20% the buffers are left. If the signed recipient authorization does not allow 20% yet, nothing is asked or signed and the client points to a wallet app instead.
- Bundles SDK 0.19.0. The token claim and stake step are unchanged.

## 1.9.2

One fix:

- A claim with several transactions in flight (the default `--parallel 4`) could stop with "Simulation does not match the authorized recovery" when one of its own transactions, or another customer's service fee, landed between the balance read and the simulation. The wallet and service changes are now read from the simulation's own balances before and after, in one call. The checks are as strict as before: the same exact split, the same per-account checks. An RPC that does not report those balances uses the earlier read, as in 1.9.1.
- Nothing else in the token claim or the stake step changed.

## 1.9.1

Fixes. One changed default to know about if you run unattended:

- `--yes` no longer withdraws deactivated stake. It answers for the token claim only, also with `--every`. Add `--stake` to include the stake. Without `--yes` the client asks about stake separately, as before.
- The stake question shows the fee and what reaches the wallet in SOL, not only the rate. With a `--max-fee-percent` below the 3% stake rate the stake is left alone and the client says why.
- A stake account that was checked and not withdrawn says why (a lockup, a changed account, a slow check or a failed read), and the exit code is 2, since the stake is still there.
- If the stake step stops after a token claim (the site cannot be reached, or a signed check fails), the token claim is still reported, also in `--json`. A failed check still exits with 4 and still stops `--every`.
- `--dry-run` no longer starts the full check: it began with a signed proof, and a dry run signs nothing.
- After the full check, the list of other sources says they hold records, not that they can all be claimed. The review shows which can.
- A rejected key proof (usually a wrong clock) and the daily scan limits now get plain messages.
- The token-claim checks are byte-identical to 1.9.0.

## 1.9.0

- After `claim --keypair <file>`, the client checks all 41 sources and lists what is left for a wallet app, such as nonce accounts or creator fees, with a private review link on a terminal. No browser check: the key signs a one-time text that starts with the Solana off-chain domain (`0xff "solana offchain"`), so it can never be a transaction or move funds. Automatic rounds (`--every`) leave this check out to stay fast.
- The stake withdrawal follows the same recipient rules as the token claim: `--service-wallet` and `--recipient-authorization` now apply to it too, and a mismatch stops it before signing.
- Bundles SDK 0.18.0. The token-claim checks are byte-identical to 1.8.0.

## 1.8.0

- `claim --keypair <file>` now also withdraws deactivated stake, after the token accounts and with its own question (`--yes` answers it). Each stake account is one transaction. The client rebuilds it from the stake account as your own RPC sees it, checks every byte, the recipient from the signed authorization and the 3% stake rate, simulates it and signs only if everything matches. Finality is checked on your RPC too. Stake with another stake authority or a lockup is left for the website.
- `scan` shows deactivated stake and points to `claim --keypair`.
- Bundles SDK 0.17.0 (`solsaver-sdk/direct`). The checks for the token claim are byte-identical to 1.7.0.

## 1.7.0

- `claim --keypair <file>` tells you when the wallet also has stake it can withdraw: deactivated and never taken out, or SOL above an active delegation. The command itself still claims token accounts only; withdraw the stake with a wallet app at https://solsaver.site.
- Bundles SDK 0.16.0. The checks for `claim` are byte-identical to 1.6.0.

## 1.6.0

- Source 41: vote accounts of retired validators. `scan` finds them. The operator can close one with an explicit `vote-withdraw` grant: it reads the account itself, refuses a validator with credits or votes in the last 15 epochs, and pays the whole balance to the withdraw authority.
- Bundles SDK 0.15.0. The checks for `claim` are byte-identical to 1.5.0. No mainnet withdrawal has been made with the new path yet.

## 1.5.0

- `claim --keypair <file> --yes --every 6h --min-net-sol 0.01`: automatic cleanup for bots. Claims whenever the estimate after fees clears the minimum, then waits. Ordinary errors skip a round; a failed security check stops the loop. Signing checks unchanged.

## 1.4.0

- `claim --keypair <file>` claims without a job code: it scans the key's wallet, quotes and then runs the same checked claim. Any number of accounts. The fee cap never goes above 10%.
- `scan <address>`, `claim <code>` and `status <code>` take the value without its flag. `--help`, `-h`, `help`, `--version`, `-v` and `version` work.
- The scan report says in plain words what is claimable now, what is worth a review and what to run next. `--json` is unchanged.
- Clear messages for common service errors. Bundles SDK 0.13.0. The signing checks are byte-identical to 1.3.0.

## 1.3.0

- Bundle SDK 0.12.0 and its single-use operator. List all 40 modules offline.
- Support native Pump.fun creator fees and classic SPL Raydium CPMM creator fees with explicit grants, destination verification and separate deposit limits.
- Keep the five retired-account paths separate from recurring token cleanup. Local tests only for these seven paths.

## 1.2.1

Recheck signer identity and authorization before signing and sending. Reject mismatched receipt signatures.

## 1.2.0

- Add full scans, module status, owner reviews and explicit cleanup quotes using SOLSAVER SDK 0.11.0. Node.js 22+ required.
- Keep approval and signing separate from discovery. Block quotes and review links on incomplete coverage.

## 1.1.1

- Show exact lamport precision in SOL amounts and avoid claiming completion when accounts were skipped.
- Bound each API and RPC request to 30 seconds. Status prints a readable summary on stderr unless --json is used.

## Unreleased

- Reject ambiguous flags and fractional basis points. Never follow redirects during API and RPC requests. Dry run checks the first available batch only.

- Clearer fees: the confirmation screen now shows the pricing in plain words, the service fee
  in SOL with its overall rate, the estimated network fees and what you receive.
- The pricing calculation is published in `cli/pricing.mjs`, the same code the service uses.

## cli-3e7c504747d6

- A missing, unreadable or malformed keypair file gives a fixed error message that never
  includes any of the file's contents, and states that nothing was signed.

## cli-1e3abcf29018

- Documented exit codes: 0 done, 1 error, 2 accounts left, 3 work open or awaiting
  reconciliation, 4 refused by a security check.
- `--json` prints one JSON result for scripts and monitoring.
- The RPC URL can come from `SOLSAVER_RPC`, and only its host is printed.
- A passed dry run reports success, so it can be chained with `&&` before the claim.

## cli-309a33a4e718

First public release.

- Bulk claims of empty token accounts and excess rent in v1 batches of up to 48 accounts.
- Every transaction decoded and checked before signing; account states, network fee, service
  share and simulation verified against your own RPC.
- Recipient and highest rate taken from an authorization signed by the built-in authority key.
- Final report of closed, kept, skipped and failed accounts with the next step.

## 1.1.0

Local SDK execution can supply sequential per-batch policy callbacks after independent RPC verification and before submission. Automation stops after a failed batch instead of retrying it.
