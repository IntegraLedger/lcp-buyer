# Changelog

Every release of `@integraledger/lcp-buyer`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

Buying by card, and MPP. The package is written anew: code for 0.1.0 needs the changes listed last.

### Added

- **Buying by card,** under an agreement that is made first. `accept` agrees and gives the prices, and a second `accept` pays,
  by the new option `card`. The key that signed the agreement signs H together with the payment.
- **MPP:** the `evm` method's `charge`, beside x402's `exact`.
- The outcome `agreed`, and the words `agreed` and `off-chain` of `LCP-Outcome`.
- `agreedIn`, `paidIn` and `reference`, which say where the agreement and the payment stand.
- `signUnderAgreement`, `digestOfCredential` and `digestOfName`, for a seller or a flow of your own.
- `pnpm run check`: every outcome, against a stand-in seller.

### Changed

- `accept` after a refusal signs only for the amount that was shown.
- `bought` gives `paidIn` in place of `transaction` and `network`.
- The steps of each protocol are `x402` and `mpp`, from the package's root, in place of `@integraledger/lcp-buyer/x402`.
- A purchase's record has another form. One made by 0.1.0 cannot be continued.

## [0.1.0] - 2026-12-21

The first release: `ask`, `accept` and `continue`, for x402's `exact` scheme on EVM networks.
