# For sellers: what a buyer's package reads and sends

**You need nothing on this page for a buyer to pay you on a ledger.** Put H where
[`@integraledger/lcp`](https://github.com/IntegraLedger/lcp) puts it, in x402's `exact` or in MPP's `charge`, and answer
as that protocol has it.

What follows says more than those protocols can: how a sale stands when nothing was settled, that whoever collects goods
again is the one who paid, and that a card's payment belongs to an agreement. These are conventions, for any seller to
use. They are no part of the Legal Context Protocol (LCP), of x402 or of MPP.

## `LCP-Outcome`: how the sale stands

One header, on the answer to a payment, says it in one word.

| `LCP-Outcome` | The sale |
|---|---|
| `declined` | None was made |
| `agreed` | The agreement stands, and the payment is owed. A 402 asks for it, with one or more MPP challenges |
| `not-taken` | Open. This payment was not taken |
| `seller-refused` | Open. The seller's own server refused, and its answer is passed on |
| `still-working` | A payment is in hand |
| `off-chain` | A payment that no public ledger shows is in hand |
| `proof-needed` | The same payment came again, and you ask for a proof of control that holds |
| `stopped` | The payment has stopped |
| `settled` | Settled by this buyer's payment. Without the goods, status 503 when they are not released yet, and 410 when there are none to collect, or 409 by MPP, whose 410 says that nothing was settled; the body can say the `transaction` and the `reason` |
| `ended` | Ended without this payment |

**Say `not-taken` when you know that this very payment was not taken, and only then.** It is the one word that frees a
buyer to pay in another way once a payment has been in hand.

- A processor that has not answered has not refused.
- A card's token that was used already is no refusal: the first use may be this buyer's own payment.
- After `not-taken`, no charge for that payment may still succeed.

Without the header, the protocol's own receipt is read, and whatever it does not say plainly is `still-working`.

A buyer sends the same payment again whenever an answer is lost. Answer it as the first time, and take it once.

With `agreed`, the body can say the `agreement`: the name of the agreement's transaction, where no receipt of the
protocol's own does.

## An agreement that comes before the price

Where the charge cannot carry H, as a card's cannot, the agreement is signed first, as a payment of its own. **Ask for
nothing in it: an amount of `0`.** That is how a buyer tells it from the price, since x402 has no word for the
difference. A buyer that signs any other amount believes that it has paid.

**Where your ledger cannot move `0`,** as those of Stellar, Hedera, XRP, Algorand and Cardano cannot, ask for the least
that it moves, and say so by one member beside H in the x402 requirement's `extra`: `"lcpAgreement": true`. A buyer is
then told that this is the agreement and no price, and what it moves. The package takes no offer that has the mark and
asks for more than that least.

## A price

A buyer is shown your request and accepts it by its hash. Of x402's requirement everything is in that hash but
`maxTimeoutSeconds`. Of an MPP challenge its `method`, `intent`, `realm` and `request` are, and on a ledger its `id`
too. So write these the same way each time: whatever is new in them, such as a time, makes a new price, which has to be
accepted anew.

A challenge on a ledger that does not say when it ends is signed for 300 seconds.

**On the XRP Ledger and Cardano the buyer pays the ledger's fee.** Say so as x402's scheme has it, by
`"areFeesSponsored": false` in the requirement's `extra`. Without it the buyer could not be told, and the package does
not take the offer.

## One agreement for each sale

An EVM token takes each signer's H once by itself. Every other ledger takes a second payment for the same H. There the
package signs **one act for one H, and never a second**: accepting again sends that same act, and once its time is over
the buyer asks you again. So give a new agreement for each sale. A buyer can pay you once for an agreement that you give
to everybody, and never again.

## The proof of control

A payment is public once it is on a ledger, and anyone can copy the signed act from there. Nobody can copy the link to
the agreement: no ledger has it. So a payment that comes again whole, with the link that your offer gave, is the
buyer's, and needs nothing more. One that comes without it can be anyone's: answer `proof-needed`, and the buyer proves
that it holds the key that signed. The package sends a proof only when it is asked for one.

The header `CONTROL-PROOF` is standard base64 of the JSON `{ "at": "<UTC, to the second>", "signature":
"<standard base64>" }`, signed as EIP-712 typed data `CollectAgain { bytes32 h; string at }`. Your
answer's `Date` tells a buyer whose clock is wrong what time to sign.

## The payment under the agreement

A card's credential says nothing of the agreement, and nobody you can name has signed it. So the key that signed the
agreement signs H together with the payment. The header `LCP-Payment-Signature` is standard base64 of that signature,
over the EIP-712 typed data `PayUnderAgreement { bytes32 h; bytes32 payment }`. The package always sends it, and you may
ignore it.

- `payment` is SHA-256 of the MPP credential's JSON in its JCS form (RFC 8785): `digestOfCredential`.
- Where a payment has no credential, it is SHA-256 of the name the processor gave *the payment*: `digestOfName`. One
  card pays for many sales, so it is never the card's name; and a hash of a card number can be guessed back, so it is
  never that.

Both signatures are on the domain `{ name: "Legal Context Protocol", version: "1" }`, which names no ledger.

**On a ledger whose wallets sign text,** which is every one but EVM networks and Tempo, the two are these lines instead,
with a line feed between them and none at the end. `At` and `Payment` are the values of `at` and `payment` above:

```text
Legal Context Protocol
Collect again
H: 0x…
At: 2026-12-30T01:02:03Z
```

```text
Legal Context Protocol
Pay under agreement
H: 0x…
Payment: 0x…
```

| Ledger | What a wallet signs | `signature` |
|---|---|---|
| Stellar | SHA-256 of `Stellar Signed Message:\n` and the text (SEP-53) | The key's 64 bytes. Of a contract, a whole signed authorization: of a transfer of 0 to itself by the contract of XLM, with a call `lcp` under it that has the text |
| Algorand | The letters `MX` and the text | The key's 64 bytes. A salted key, such as Falcon's, proves nothing by a text |
| Solana | The text as it stands | The key's 64 bytes |
| XRP Ledger | The text as it stands: an ed25519 key its bytes, a secp256k1 key the first half of their SHA-512 | The key's 33 bytes, and the signature behind them |
| Cardano | CIP-30's `signData` of the text (CIP-8), with `hashed` as `false` | The two values that it gives, one behind the other: `signature`, a COSE_Sign1, and `key`, a COSE_Key |
| Hedera | `\x19Hedera Signed Message:\n`, the text's length in bytes, and the text (HIP-820) | The ledger's own encoding of a `SignatureMap`, with whole public keys |

## H in the processor's records

This is advice, and nothing that the package reads or sends. Write H beside the charge, in the metadata your processor
keeps, in one field: `legal_context`, with the value `lcp:sha256:0x…`. It lets you find the agreement of a charge. It
proves nothing, since you can change it. Do not write the link to the agreement there: the agreement is private to its
parties, and others read those records.
