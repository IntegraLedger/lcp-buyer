# For sellers: what a buyer's package reads and sends

These are conventions for sellers that use the Legal Context Protocol (LCP). They are no part of x402 or of MPP.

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

**Say `not-taken` when you know that this very payment was not taken, and only then.** It is the one word that frees a buyer
to pay in another way once a payment has been in hand.

- A processor that has not answered has not refused.
- A card's token that was used already is no refusal: the first use may be this buyer's own payment.
- After `not-taken`, no charge for that payment may still succeed.

Without the header, the protocol's own receipt is read, and whatever it does not say plainly is `still-working`.

A buyer sends the same payment again whenever an answer is lost. Answer it as the first time, and take it once.

With `agreed`, the body can say the `agreement`: the name of the agreement's transaction, where no receipt of the protocol's
own does.

## An agreement that comes before the price

Where the charge cannot carry H, as a card's cannot, the agreement is signed first, as a payment of its own. **Ask for
nothing in it: an amount of `0`.** That is how a buyer tells it from the price, since x402 has no word for the difference.
A buyer that signs any other amount believes that it has paid.

## A price

A buyer is shown your whole request and accepts it by its hash. Only what is new at each asking is left out of that hash: a
challenge's `expires`, x402's `maxTimeoutSeconds`, and the `id` of a request made under an agreement. So write a request the
same way each time: anything else that is new in it, such as a time, is a new price, and has to be accepted anew.

A challenge on a ledger that does not say when it ends is signed for 300 seconds.

## The proof of control

A payment is public once it is on a ledger, and anyone can copy the signed act from there. Nobody can copy the link to the
agreement: no ledger has it. So a payment that comes again whole, with the link that your offer gave, is the buyer's, and
needs nothing more. One that comes without it can be anyone's: answer `proof-needed`, and the buyer proves that it holds the
key that signed. The package sends a proof only when it is asked for one.

The header `CONTROL-PROOF` is standard base64 of the JSON `{ "at": "<UTC, to the second>", "signature":
"<standard base64>" }`, signed as EIP-712 typed data `CollectAgain { bytes32 h; string at }`. Your
answer's `Date` tells a buyer whose clock is wrong what time to sign.

## The payment under the agreement

A card's credential says nothing of the agreement, and nobody you can name has signed it. So the key that signed the
agreement signs H together with the payment. The header `LCP-Payment-Signature` is standard base64 of that signature, over
the EIP-712 typed data `PayUnderAgreement { bytes32 h; bytes32 payment }`. The package always sends it, and you may ignore
it.

- `payment` is SHA-256 of the MPP credential's JSON in its JCS form (RFC 8785): `digestOfCredential`.
- Where a payment has no credential, it is SHA-256 of the name the processor gave *the payment*: `digestOfName`. One
  card pays for many sales, so it is never the card's name; and a hash of a card number can be guessed back, so it is
  never that.

Both signatures are on the domain `{ name: "Legal Context Protocol", version: "1" }`, which names no ledger.

## H in the processor's records

Write H beside the charge, in the metadata your processor keeps, in one field: `legal_context`, with the value
`lcp:sha256:0x…`. It lets you find the agreement of a charge. It proves nothing, since you can change it. Do not write the
link to the agreement there: the agreement is private to its parties, and others read those records.
