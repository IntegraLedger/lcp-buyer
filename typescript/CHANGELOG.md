# Changelog

Every release of `@integraledger/lcp-buyer`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). While the version is 0.x, a minor release may remove or
rename exports and change a function's arguments or answers; a patch release does not.

## [0.1.0] - unreleased

The first release.

- `lcpBuyer` with `ask`, `accept` and `continue`, for x402's `exact` scheme on EVM networks.
- `rules`, for the AI that runs a buyer agent, and `TABLE`, the outcomes it is told.
- Every step on its own, from the package root and from `@integraledger/lcp-buyer/x402`.
- `saveTo` and `readFrom`, from `@integraledger/lcp-buyer/folder`.

It replaces `@integraledger/terms`.
