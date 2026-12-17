# @integraledger/lcp-buyer

For developers of buyer agents: buy from sellers that use the
[Legal Context Protocol](https://github.com/IntegraLedger/lcp-core) (LCP).

A seller that uses LCP asks the buyer to accept an agreement before it sells. The payment itself carries the acceptance:
the buyer signs over H, the hash of that exact agreement. An ordinary payment client does not do this, so the seller
refuses it. Add this package and the same purchase goes through.

It gives you two things:

- **the code**, which checks the agreement's hash, signs the payment with H in its place, sends it, and follows the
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
[`example/buy.mjs`](./example/buy.mjs) is a whole program that asks, accepts, and continues a purchase after a crash.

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
| `not-moved` | Nothing was signed |
| `not-taken` | The seller says it did not take the payment |
| `may-have-moved` | Not known |
| `moved` | The seller says the sale settled |

**From `ask`.** Nothing is signed, so `money` is `not-moved`.

| `outcome` | When |
|---|---|
| `agreement-offered` | The agreement was fetched and its hash is H. `h`, `agreement`, `price` and `payTo` say what is offered |
| `no-payment-needed` | The seller answered without asking for a payment. `response` is its answer |
| `no-agreement` | The seller asks for a payment and offers no agreement. The package does not pay it. `response` is its answer, for your ordinary payment client |
| `seller-declined` | Any other answer |
| `hash-mismatch` | The agreement at the seller's link is not the one H names |
| `agreement-unavailable` | The agreement could not be fetched or is too large, or the offer is broken |
| `cannot-pay` | The seller takes no form of payment this package and your settings allow |

`unfinished` lists your earlier purchases of the same thing that are still in hand.

**From `accept` and `continue`.**

| `outcome` | `money` | What you can do |
|---|---|---|
| `bought` | `moved` | Use `response`. `goods` says if the seller no longer keeps them, or has not released them yet |
| `payment-not-accepted`, `offer` is `open` | `not-taken` | Accept the same agreement again, or leave it |
| `payment-not-accepted`, `offer` is `ended` | `not-taken` | Ask again, for a new agreement |
| `seller-declined` | `not-taken` | The seller's own server refused. `offer` is `open` |
| `still-working` | `may-have-moved` | Continue this purchase |
| `stopped` | `may-have-moved` | Contact the seller and give it H. You can continue later |

**Why `continue`, and not `ask` again.** Each ask begins a new sale with a new H, and can be paid as well as the first.
`continue` sends the payment you already signed. A signer's H is taken once on a token, so sending the same payment
again, or accepting the same agreement again with the same signer, network and token, cannot pay twice.

Once a payment has been sent, `accept` and `continue` do not throw. Whatever goes wrong is `still-working`, with the
reason.

## After a crash

The package keeps purchases in memory. Give it `save` and it hands you each signed payment before it is sent, so that
another process can continue it. Without a saved record, a purchase cut off by a crash cannot be continued.

```ts
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";

const buyer = lcpBuyer({ signer, save: saveTo("./purchases") });

for (const record of await readFrom("./purchases")) await buyer.continue(record);
```

`save` can be any function. The record is plain JSON. It holds your request's own headers, so keep it private.
`asked.record` is the same thing before a payment, for an agent that accepts from another process.

## Settings

Only `signer` is required.

| | Default |
|---|---|
| `signer` | Any object with an `address` and `signTypedData`, such as a viem account |
| `networks`, `tokens` | Every one the seller offers, in the seller's order. A list allows only those, most wanted first |
| `choose` | The first. A function that picks one of the options |
| `wait` | `{ total: 300, first: 2, most: 30 }` seconds: in all, before the second sending, and the longest between two |
| `save` | None |
| `largestAgreement` | 1,000,000 bytes |
| `allowHttp` | `false`. LCP requires `https` for an agreement |
| `usableSeconds` | How long the seller's offer lets a signature be used |
| `clock` | The machine's. Sellers refuse a payment from a clock that is more than about a minute fast |
| `fetch` | The platform's own |
| `words` | Your own words for `next`, by the row of `TABLE` they replace |

`accept` takes `signer`, `networks`, `tokens`, `choose`, `wait` and `signal` for one call; `continue` takes `signer`,
`wait` and `signal`.

## Use the steps on their own

Each step is exported, for a flow of your own.

| From | Step |
|---|---|
| `@integraledger/lcp-buyer` | `fetchAgreement`, `makeProof`, `TABLE`, `rules` |
| `@integraledger/lcp-buyer/x402` | `readOffer`, `readOptions`, `signPayment`, `presentPayment`, `readAnswer` |
| `@integraledger/lcp-buyer/folder` | `saveTo`, `readFrom` |

## What a seller answers

A seller can say the state of a sale in one header, `LCP-Outcome`, on its answer to a payment. This package reads it. It
is a convention for LCP sellers, and no part of x402.

| `LCP-Outcome` | The sale |
|---|---|
| `declined` | None was made |
| `not-taken` | Open. This payment was not taken |
| `seller-refused` | Open. The seller's own server refused, and its answer is passed on |
| `still-working` | A payment is in hand |
| `proof-needed` | The same payment came again without a proof of control that holds |
| `stopped` | The payment has stopped |
| `settled` | Settled by this buyer's payment. Status 410 when the goods are no longer kept, 503 when they are not released yet |
| `ended` | Ended without this payment |

Without the header, x402's own answer is read. A success is `bought`, a plain failure of a payment sent once is
`payment-not-accepted`, and anything else is `still-working`.

**The proof of control.** A payment is public once it is on a ledger, so a seller can ask whoever presents it again to
prove that they hold the key that signed it. The proof is the header `CONTROL-PROOF`: standard base64 of the JSON
`{ "at": "<UTC, to the second>", "signature": "<standard base64>" }`, signed as EIP-712 typed data
`CollectAgain { bytes32 h; string at }` on the domain `{ name: "Legal Context Protocol", version: "1" }`. The package
makes one whenever it sends a payment again.

## What it pays

x402 version 2, the `exact` scheme, on EVM networks, with a token that takes EIP-3009 authorizations such as USDC, from
an ordinary account. The package reads no ledger, holds no key, and does not judge the terms.

## License

[Apache-2.0](./LICENSE)
