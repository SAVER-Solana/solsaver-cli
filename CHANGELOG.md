# Changelog

Releases are named `cli-` plus the first 12 hex digits of the file's SHA-256.

## cli-309a33a4e718

First public release.

- Bulk claims of empty token accounts and excess rent in v1 batches of up to 48 accounts.
- Every transaction decoded and checked before signing; account states, network fee, service
  share and simulation verified against your own RPC.
- Recipient and highest rate taken from an authorization signed by the built-in authority key.
- Final report of closed, kept, skipped and failed accounts with the next step.
