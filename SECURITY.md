# Security

Please report a vulnerability in this client privately to **support@solsaver.site** with the
subject "Security". Include what you found, how to reproduce it and the release (`cli-…`) you
tested. Do not open a public issue for it.

In scope: anything that would let the client sign a transaction other than the claim it
displays, send SOL or tokens anywhere other than your wallet and the authorized service share,
accept an authorization not signed by the built-in authority key, or read or send your keypair.

The client never sends your keypair anywhere. If anyone asks you for a seed phrase or private
key on behalf of SOLSAVER, it is not us.
