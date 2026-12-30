# Changelog

Every release of `@integraledger/lcp-buyer`, newest first. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [1.0.0] - 2026-12-30

### Added

- **The package runs in browsers and in Workers.** It asks for nothing of Node.js's own, but for `./folder`, which keeps
  files. Every release is checked in Chrome, Firefox, WebKit and workerd.
- **`ledgers`: accounts on ledgers other than EVM's.** Each ledger has an entry of its own, so that a program loads only
  those that it pays on. Such a ledger takes a second payment for the same H, so the package signs one act for one H,
  and never a second.
- **Hedera,** by x402: `@integraledger/lcp-buyer/hedera`.
- **Tempo,** by MPP: `@integraledger/lcp-buyer/tempo`.
- **Stellar,** by x402: `@integraledger/lcp-buyer/stellar`.
- **The XRP Ledger,** by x402: `@integraledger/lcp-buyer/xrpl`. There the buyer pays the ledger's fee, and `next` says
  so.
- **Algorand,** by x402: `@integraledger/lcp-buyer/algorand`.
- **Solana,** by x402 and MPP: `@integraledger/lcp-buyer/solana`. A payment there lives for about half a minute.
- **Cardano,** by x402: `@integraledger/lcp-buyer/cardano`. The package makes the whole transaction, and there too the
  buyer pays the ledger's fee.
- **`lcpAgreement`, by which a seller marks an agreement alone** where its ledger cannot move 0. `agreedFor` says what
  it moved.
- **Every error that the package throws has a fixed word as its `code`,** as those of `@integraledger/lcp-core` and
  `@integraledger/lcp` have. The type `ErrorWord` names them. `no-setting` is one: the buyer has no account on the
  ledger.

### Changed

- It depends on `@integraledger/lcp-core` 1.0.0 and `@integraledger/lcp` 1.0.0, and reads a seller's offer by their rule
  for JSON. A number is refused where it is another number once it is held as a double and written again in its shortest
  form, and so are a negative zero, half of a surrogate pair and a noncharacter of Unicode. So `ask` now takes an offer
  that holds `9007199254740992`, and gives `agreement-unavailable` for one that holds `0.10000000000000001`.
- A record that is given, in `records` or in place of H, is held to its whole form before anything of it is used, and
  its prices to the offer in it. One that was spoiled is refused by a word that says where, and `readFrom` lists its
  file as `unreadable`. It broke `standing`, or was gone by.
- **`unfinished` also lists a purchase that was refused or has ended, while what was signed for it can still be taken,**
  and says until when. `next` says to wait until then: a new agreement for the same thing could be paid as well.
- `signer` is no longer required. Without it, a price on an EVM network is `cannot-pay`.
- `next` warns at `no-agreement` too of an earlier purchase of the same thing, before an ordinary payment client pays
  for it.
- What a signer gives after its call was over is kept, and the next call sends it. It was dropped.
- `saveTo` keeps an offer for which nothing is signed in `<H>.offer.json`, and of several processes that sign for one H
  at the same time saves one alone.
- For a flow of your own: `PaymentProtocol` has `prepare` in place of `sign`, and gives its prices as one list.
  `readOffered` takes the buyer's accounts beside its preferences, and `payByCard` an account in place of a signer.
  `makeProof` and `signUnderAgreement` take an account that signs text too.
- **`forget` throws `would-forget`** while a payment of that purchase is being made, or can still be taken. It dropped
  any.
- `@x402/evm` is no dependency, and neither is what it brought. The names of the tokens that it lists are in the
  package.
- The package holds what is run, and no longer the example, which is in the repository, in
  [`typescript/example/`](https://github.com/IntegraLedger/lcp-buyer/tree/main/typescript/example).
- `next` no longer tells an AI, of an agreement that is made before the payment, that the price is in it: the package
  has not read it. It says to look there for what will be owed.
- The `reason` for an x402 offer that cannot be read says so. It said that its legal context was broken, also where the
  fault was elsewhere in the offer.

### Fixed

- **`accept(h)` could pay for another thing than the one it was shown for,** at another price, where a seller gives one
  agreement for two things, which differ in method, address or body. H stood for the thing that was asked for last, or
  whose record was given last. It stands for the first until `forget(h)`: `ask` for another thing gives
  `agreement-unavailable`, also where the first was bought or is in hand, and the record of another thing is refused.
- **After a `save` that failed, or that was slower than the call, `accept` signed again,** also where the store had the
  first one. What was signed is held from that moment, and accepting again sends it, where the call names that price. A
  call for another price sends nothing, and its `reason` says what is held.
- **By card, a payment was sent with an empty `LCP-Payment-Signature`** where the signer gave `0x`. Now nothing is sent,
  as on a ledger.
- **`accept` could throw after a payment was sent,** where the developer's own `choose` threw at the prices of the
  seller's answer. The seller's word is kept and told, `reason` says what was thrown, and it counts as choosing none.
- **`not-moved` was said after a charge,** where the answer to the agreement was lost or said to wait, another process
  then paid under it, and the seller said `settled`. It is `moved`.
- After `bought`, where the seller later answered in another word, `response` was an answer that had been read already,
  and two calls of `continue` at once threw. It is absent.
- **`ask` followed a redirect from `https` to `http`,** and the payment then went there in the clear. Such a redirect is
  not followed, and is told as `seller-declined`.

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
