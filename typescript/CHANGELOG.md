# Changelog

Every release of `@integraledger/lcp-buyer`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [0.2.0] - 2026-12-24

Buying by card, and MPP. The package is written anew: code for 0.1.0 needs the changes listed last.

### Added

- **Buying by card,** under an agreement that is made first. `accept` agrees and gives the prices, and a second `accept` names
  one and pays it, by the new option `card`. The key that signed the agreement signs H together with the payment.
- **MPP:** the `evm` method's `charge`, beside x402's `exact`.
- **Every price a buyer can take is in `prices`,** with the seller's whole request, and an `id` that `accept` takes as `pays`.
- `standing(record)`: how a purchase stands, from its record alone.
- The option `records`: purchases that were saved before, so that `ask` knows of them after a restart.
- `knows(record, kept)`: whether a record may take the place of another. `saveTo` asks it, and never writes over a payment that
  the new record does not know.
- The outcome `agreed`, and the words `agreed` and `off-chain` of `LCP-Outcome`.
- `agreedIn`, `paidIn` and `reference`, which say where the agreement and the payment stand; and `goods: "not-given"`.
- `signUnderAgreement`, `digestOfCredential` and `digestOfName`, for a seller or a flow of your own.
- `SELLERS.md`, and `pnpm run check`.

- `next` warns of an unfinished purchase of the same thing, and of an agreement that is not text. A `reason` comes with
  `hash-mismatch`, and with a price that the offer does not have.
- `example/` comes with the package, and the README's tools for an AI hold the limit in code.
- **A buyer whose account is a contract** (ERC-1271): a signer that says `type: "smart"` signs in whatever form it has.

### Changed

- A proof of control is made only when a seller asks for one. What was sent goes again as it went.
- A key's signature whose `v` is written as 0 or 1 is taken, and written as tokens take it.
- `viem` is a peer dependency, from 2.58.13 on: the developer's own copy of it is the only one.
- `save` is given the record after each answer too, and not only when something was signed.
- `readFrom` gives `{ records, unreadable }`, and holds nothing when there is no folder yet. A record of 0.1.0 is `unreadable`.
- `accept` and `continue` take no `networks`, `tokens` or `choose` of their own: name the price in `pays`.
- `price` has `currency`, `to` and `seconds`; `asset` and `payTo` are gone.
- `bought` gives `paidIn` in place of `transaction` and `network`, and stays `bought` whatever the seller says later.
- `ask` has an end, as the other calls do, and never replaces a purchase that has begun.
- The steps of each protocol are `x402` and `mpp`, from the package's root, in place of `@integraledger/lcp-buyer/x402`.
- A purchase's record has another form. One made by 0.1.0 cannot be continued, and is refused with an error that says so.

## [0.1.0] - 2026-12-21

The first release: `ask`, `accept` and `continue`, for x402's `exact` scheme on EVM networks.
