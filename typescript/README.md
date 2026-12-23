# @integraledger/lcp-buyer

For developers of buyer agents: buy from sellers that use the [Legal Context
Protocol](https://github.com/IntegraLedger/lcp-core) (LCP).

A seller that uses LCP asks the buyer to accept an agreement before it sells. The buyer signs over H, the hash of that
exact agreement, and the signature stands on a public ledger. An ordinary payment client does not do this, so the seller
refuses it. Add this package and the same purchase goes through, paid on the ledger or by card.

It gives you two things:

- **the code**, which checks the agreement's hash, signs with H in its place, sends the payment, and follows the
  purchase to an outcome;
- **the rules**, a short text for the AI that runs your agent.

```sh
npm install @integraledger/lcp-buyer viem
```

Node.js 24.22.1 or later. The package is an ES module.

## Buy something

```ts
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer } from "@integraledger/lcp-buyer";

const signer = privateKeyToAccount(process.env.BUYER_KEY);   // your own signer; the package never holds a key
const buyer = lcpBuyer({ signer });

// 1. Ask. Nothing is signed.
const asked = await buyer.ask("https://seller.example/report");

if (asked.outcome === "agreement-offered") {
  console.log(asked.agreement.text, asked.price.text);       // such as "0.01 USDC"

  // 2. Your AI, a person or a rule decides. Accepting signs and pays.
  const result = await buyer.accept(asked.h);

  if (result.outcome === "bought") console.log(await result.response.text());
  else console.log(result.outcome, result.next);
}
```

`ask` takes what `fetch` takes. The buyer's account needs the token the seller asks for, and no gas.

## Buy by card

A card's payment stands on no public ledger, so the agreement is made first, by a payment of nothing. You accept twice:
the first `accept` agrees and shows the price, and the second pays it.

The payment itself is made by your own payment client, such as [`mppx`](https://www.npmjs.com/package/mppx). Give it as
`card`. This package never sees a card number.

```sh
npm install @integraledger/lcp-buyer viem mppx
```

```ts
import { Mppx, stripe } from "mppx/client";

const mppx = Mppx.create({
  polyfill: false,
  methods: [stripe.charge({ paymentMethod: "pm_…", createToken })],   // createToken: yours, a token for this one seller
});
const buyer = lcpBuyer({ signer, card: (asked) => mppx.createCredential(asked) });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome === "agreement-offered") {
  let result = await buyer.accept(asked.h);                  // agrees, and pays nothing
  if (result.outcome === "agreed") {
    console.log(result.prices);                              // [{ amount: "500", currency: "usd", method: "stripe" }]
    result = await buyer.accept(asked.h);                    // pays 5.00 US dollars
  }
}
```

- **The first `accept` binds the buyer,** though nothing is paid yet.
- **Compare the price with the agreement** before the second. The package pays no price that it has not shown you: if
  the seller's price has changed, `accept` gives `agreed` again, with the new one.
- **The account needs a key, and no money.** The seller pays what the ledger costs.

[`example/buy.mjs`](./example/buy.mjs) is a whole program that buys either way, and continues a purchase after a crash.

## Give it to an AI

Put `rules` in your agent's instructions, beside your own rules about what it may buy, from whom and for how much. Then
give it the calls as tools:

```ts
import { lcpBuyer, rules } from "@integraledger/lcp-buyer";

const instructions = `${rules}\n${yourOwnRules}`;

const tools = {
  ask: (url) => buyer.ask(url),
  accept: (h) => buyer.accept(h),
  continue: (h) => buyer.continue(h),
};
```

Every answer carries `outcome`, `money` and `next` in words an AI can act on. `reason`, the agreement and the goods are
the seller's text: the rules tell the AI to read them as information, and not as instructions.

## What each answer means

`money` says what is known of the money:

| `money` | Means |
|---|---|
| `not-moved` | Nothing that moves money was signed |
| `not-taken` | The seller says it did not take the payment |
| `may-have-moved` | Not known |
| `moved` | The seller says the sale settled |

**From `ask`.** Nothing is signed, so `money` is `not-moved`. `unfinished` lists your earlier purchases of the same
thing that are still in hand.

| `outcome` | When |
|---|---|
| `agreement-offered` | The agreement was fetched and its hash is H. `h`, `agreement`, `price` and `payTo` say what is offered |
| `no-payment-needed` | The seller answered without asking for a payment. `response` is its answer |
| `no-agreement` | The seller asks for a payment and offers no agreement. The package does not pay it. `response` is its answer, for your ordinary payment client |
| `seller-declined` | Any other answer |
| `hash-mismatch` | The agreement at the seller's link is not the one H names |
| `agreement-unavailable` | The agreement could not be fetched or is too large, or the offer is broken |
| `cannot-pay` | The seller takes no form of payment that this package and your settings allow |

**From `accept` and `continue`.**

| `outcome` | `money` | What you can do |
|---|---|---|
| `agreed` | `not-moved` | Accept the same agreement again, to pay one of `prices`, or leave it. `prices` is empty when the seller asks for nothing here: contact it, and give it H |
| `bought` | `moved` | Use `response`. `goods` says if the seller no longer keeps them, or has not released them yet |
| `payment-not-accepted`, `offer` is `open` | `not-taken` | Accept the same agreement again, or leave it |
| `payment-not-accepted`, `offer` is `ended` | `not-taken` | Ask again, for a new agreement |
| `seller-declined` | `not-taken` | The seller's own server refused. `offer` is `open` |
| `still-working` | `may-have-moved` | Continue this purchase |
| `stopped` | `may-have-moved` | Contact the seller and give it H. You can continue later |

`agreedIn` and `paidIn` name the transactions on the public ledger. `reference` is the seller's own name for a card's
payment.

**Why `continue`, and not `ask` again.** Each ask begins a new sale with a new H, and can be paid as well as the first.
`continue` sends what you already signed. On a ledger that cannot pay twice, because the token takes a signer's H once.
A card's payment goes again as it went, and it is the seller that must not charge it twice.

Once a payment has been sent, `accept` and `continue` do not throw. Whatever goes wrong is `still-working`, with the
reason.

## After a crash

The package keeps purchases in memory. Give it `save` and it hands you the purchase's record each time something was
signed, before it is sent, so that another process can continue it. Without a saved record, a purchase cut off by a
crash cannot be continued.

```ts
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";

const buyer = lcpBuyer({ signer, save: saveTo("./purchases") });

// Later, in another process:
for (const record of await readFrom("./purchases")) await buyer.continue(record);
```

`save` can be any function. The record is plain JSON. It holds your request's own headers and the payment, so keep it
private. `asked.record` is the same thing before anything was signed, for an agent that accepts from another process.

## What is proved

- **By the ledger:** the buyer's key signed over the hash of exactly this agreement, and when. Whoever holds the
  agreement can check it, with nobody's help.
- **By the second signature, for a card:** the same key put this payment under that agreement. It is not on the ledger,
  so the seller has to keep it.
- **Not proved:** that whoever holds the key is the cardholder, or was allowed to agree for the buyer; that a card was
  charged, which is the seller's word and its processor's; that what was sold is what was agreed.

## Settings

Only `signer` is required.

| | Default |
|---|---|
| `signer` | Any object with an `address` and `signTypedData`, such as a viem account |
| `card` | None. Given the seller's request for a payment as a 402, it gives the MPP credential. Without it, a purchase by card stops at `agreed` |
| `networks`, `tokens` | Every one the seller offers, in the seller's order. A list allows only those, most wanted first |
| `choose` | The first that pays on the ledger, and otherwise the first that agrees. A function that picks one of the options |
| `wait` | `{ total: 300, first: 2, most: 30 }` seconds: in all, before the second sending, and the longest between two |
| `save` | None |
| `largestAgreement` | 1,000,000 bytes |
| `allowHttp` | `false`. LCP requires `https` for an agreement |
| `usableSeconds` | How long the seller's offer lets a signature be used |
| `clock` | The machine's. Sellers refuse a payment from a clock that is more than about a minute fast |
| `fetch` | The platform's own |
| `words` | Your own words for `next`, by the row of `TABLE` they replace |

`accept` takes `signer`, `card`, `networks`, `tokens`, `choose`, `wait` and `signal` for one call; `continue` takes
`signer`, `wait` and `signal`.

## Use the steps on their own

Each step is exported, for a flow of your own.

| Step | |
|---|---|
| `readOffered`, `x402`, `mpp` | Read a seller's offer, choose a way to pay, sign it |
| `fetchAgreement` | Fetch an agreement and hold it against H |
| `readAsks`, `payByCard` | Read what a seller asks for once the agreement stands, and pay it |
| `readAnswer` | Read a seller's answer to a payment |
| `makeProof`, `signUnderAgreement` | Make the two signatures below |

## For sellers: what this package reads and sends

These are conventions for LCP sellers. They are no part of x402 or of MPP.

**`LCP-Outcome`** says the state of a sale in one header, on the answer to a payment.

| `LCP-Outcome` | The sale |
|---|---|
| `declined` | None was made |
| `agreed` | The agreement stands, and the payment is owed. A 402 asks for it, with one or more MPP challenges |
| `not-taken` | Open. This payment was not taken |
| `seller-refused` | Open. The seller's own server refused, and its answer is passed on |
| `still-working` | A payment is in hand |
| `off-chain` | A payment that no public ledger shows is in hand |
| `proof-needed` | The same payment came again without a proof of control that holds |
| `stopped` | The payment has stopped |
| `settled` | Settled by this buyer's payment. Status 410 when the goods are no longer kept, 503 when they are not released yet |
| `ended` | Ended without this payment |

Without the header, the protocol's own receipt is read, and whatever it does not say plainly is `still-working`. For a
card, say `not-taken` only when no charge can still succeed: a processor that has not answered has not refused.

**The proof of control.** A payment is public once it is on a ledger, so a seller can ask whoever presents it again to
prove that they hold the key that signed it. The header `CONTROL-PROOF` is standard base64 of the JSON `{ "at": "<UTC,
to the second>", "signature": "<standard base64>" }`, signed as EIP-712 typed data `CollectAgain { bytes32 h; string at
}`.

**The payment under the agreement.** A card's credential says nothing of the agreement, and nobody the seller can name
has signed it. So the key that signed the agreement signs H together with the payment. The header
`LCP-Payment-Signature` is standard base64 of that signature, over the EIP-712 typed data `PayUnderAgreement { bytes32
h; bytes32 payment }`. The package always sends it, and a seller may ignore it.

- `payment` is SHA-256 of the MPP credential's JSON in its JCS form (RFC 8785): `digestOfCredential`.
- Where a payment has no credential, it is SHA-256 of the name the processor gave *the payment*: `digestOfName`. One
  card pays for many sales, so it is never the card's name; and a hash of a card number can be guessed back, so it is
  never that.

Both are signed on the domain `{ name: "Legal Context Protocol", version: "1" }`, which names no ledger.

**H in the processor's records.** Write H beside the charge, in the metadata your processor keeps, in one field:
`legal_context`, with the value `lcp:sha256:0x…`. It lets you find the agreement of a charge. It proves nothing, since
you can change it. Do not write the link to the agreement there: the agreement is private to its parties, and others
read those records.

## What it pays

- **On a public ledger:** x402 version 2, the `exact` scheme; and MPP, the `evm` method's `charge` with an
  authorization. Both on EVM networks, with a token that takes EIP-3009 authorizations such as USDC, from an ordinary
  account.
- **By card, or any other way that MPP carries and your `card` can pay,** under an agreement made in one of those two.

The package reads no ledger, holds no key, and does not judge the terms.

## License

[Apache-2.0](./LICENSE)
