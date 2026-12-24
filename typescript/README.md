# @integraledger/lcp-buyer

For developers of buyer agents: buy from sellers that use the [Legal Context
Protocol](https://github.com/legal-context-protocol/legal-context-protocol/blob/main/spec/legal-context-protocol-v1.md) (LCP).

A seller that uses LCP asks the buyer to accept an agreement before it sells. The buyer signs over H, the hash of that
exact agreement, and the signature stands on a public ledger. An ordinary payment client does not do this, so the seller
refuses it. Add this package and the same purchase goes through, paid on the ledger or by card.

It works beside the two protocols by which a server asks for a payment, with the HTTP status 402: [x402](https://x402.org),
which pays on a public ledger, and [MPP](https://mpp.dev), the Machine Payments Protocol, which pays on a ledger, by card
and in other ways.

```sh
npm install @integraledger/lcp-buyer viem
```

Node.js 24.22.1 or later. The package is an ES module.

## Buy something

```ts
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";

// Your own signer: the package never holds a key.
const signer = privateKeyToAccount(process.env.BUYER_KEY as `0x${string}`);
const buyer = lcpBuyer({ signer, save: saveTo("./purchases") });

// 1. Ask. Nothing is signed.
const asked = await buyer.ask("https://seller.example/report");

if (asked.outcome === "agreement-offered") {
  console.log(asked.agreement.text, asked.price.text); // such as "0.01 USDC"

  // 2. Your AI, a person or a rule decides. Accepting signs, and pays the price that was shown.
  const result = await buyer.accept(asked.h);

  if (result.outcome === "bought") console.log(await result.response?.text());
  else console.log(result.outcome, result.next, result.reason);
} else {
  console.log(asked.outcome, asked.next);
}
```

`ask` takes what `fetch` takes, and keeps the method, the address, the headers and the body: the same request goes again
with the payment. It follows redirects, as a browser does. Whatever else your requests need, such as a proxy, belongs in the
setting `fetch`. The buyer's account needs the token the seller asks for, and nothing for the ledger's own fee, which the
seller pays.

**The price.** A seller can take several: `asked.prices` has every one that you can pay, and `asked.price` is the first
of them. `accept(asked.h)` pays that one, as it was shown last. `accept(asked.h, { pays: price.id })` pays another. The
`id` names the seller's whole request, which is in `price.request`, so nothing is ever paid that you were not shown.

**The package has no spending limit.** Compare `network`, `currency` and `amount` in your own code before you accept.
`amount` is in the token's smallest unit, and `text` is there only for tokens that x402 lists: for any other, nobody here
knows what the amount is worth.

## Buy by card

A card's payment stands on no public ledger, so the agreement is made first, by a payment of nothing. You accept twice.
**The first `accept` binds you,** though the price it names is 0: what you will owe is in the agreement's text. The seller
then asks for its price, and the second `accept` names it and pays it.

The payment itself is made by your own payment client, here [`mppx`](https://www.npmjs.com/package/mppx). This package
never sees a card number.

```sh
npm install @integraledger/lcp-buyer viem mppx
```

```ts
import { Mppx, stripe } from "mppx/client";
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";

const mppx = Mppx.create({
  polyfill: false,
  methods: [
    stripe.charge({
      paymentMethod: "pm_…", // your card, by your processor's name for it
      // Your own server, which holds your processor's secret key, makes a token that pays this seller, this much, once.
      createToken: async ({ paymentMethod, amount, currency, networkId, expiresAt }) => {
        const answer = await fetch("https://your-server.example/token", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ paymentMethod, amount, currency, networkId, expiresAt }),
        });
        if (!answer.ok) throw new Error(`no token was made: ${answer.status}`);
        return ((await answer.json()) as { token: string }).token;
      },
    }),
  ],
});

const signer = privateKeyToAccount(process.env.BUYER_KEY as `0x${string}`);
const buyer = lcpBuyer({ signer, save: saveTo("./purchases"), card: (asked) => mppx.createCredential(asked) });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome === "agreement-offered") {
  console.log(asked.agreement.text);
  let result = await buyer.accept(asked.h); // agrees, and pays nothing

  if (result.outcome === "agreed") {
    // Compare the prices with the agreement. Here: one payment, of at most 5.00 US dollars.
    const price = result.prices.find(
      ({ intent, currency, amount }) => intent === "charge" && currency === "usd" && Number(amount) <= 500,
    );
    if (price !== undefined) result = await buyer.accept(asked.h, { pays: price.id });
  }

  if (result.outcome === "bought") console.log(await result.response?.text());
  else console.log(result.outcome, result.next, result.reason);
} else {
  console.log(asked.outcome, asked.next);
}
```

- **`amount` is in the currency's smallest unit:** `"500"` in `usd` is 5.00 US dollars.
- **Accepting again without a price pays nothing.** It shows the prices as they are now.
- **`card` gives a credential that the seller collects. It must never pay by itself:** a client that moves the money and
  gives back a receipt can pay twice. Give it the answer as it comes, for payment clients check the address in it.
- **One process at a time** for a purchase by card. On a ledger the token takes each acceptance once; a card does not.
- **The account needs a key, and no money.**

[`example/buy.mjs`](./example/buy.mjs), which comes with the package, is a whole program that
buys either way, and continues a purchase after a crash.

## Give it to an AI

Put `rules`, a short text, in your agent's instructions, beside your own about what it may buy and from whom. Hold the limit
in code: an AI's instructions are none. Then give it the three calls as tools, whose results it can read:

```ts
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer, rules, type Accepted, type Asked, type Price } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";

// What it may pay for one purchase: up to 5 USDC, on Base Sepolia.
const USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
const allowed = ({ network, currency, amount }: Price) =>
  network === "eip155:84532" && currency.toLowerCase() === USDC && BigInt(amount) <= 5_000_000n;

const { records } = await readFrom("./purchases"); // what was bought, agreed or begun before this program started
const buyer = lcpBuyer({
  signer: privateKeyToAccount(process.env.BUYER_KEY as `0x${string}`),
  records,
  save: saveTo("./purchases"),
  wait: { total: 45 }, // seconds: with ten more for the goods, less than your AI's limit for one tool call
});

// The agreement and the goods as text. The record stays here: it holds your request's own headers.
async function readable(told: Asked | Accepted) {
  const agreement = "agreement" in told ? told.agreement.text : undefined;
  const said = { ...told, agreement, response: undefined, record: undefined };
  if (!("response" in told) || told.response === undefined) return said;
  // Goods can break off on their way, or never end. They are paid for all the same, and can be collected again.
  const { promise: late, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(reject, 10_000, new Error("it took too long"));
  try {
    return { ...said, response: await Promise.race([told.response.text(), late]) };
  } catch (error) {
    const collect = told.outcome === "bought" ? " Continue this purchase to collect the goods." : "";
    const why = `The seller's answer did not arrive whole: ${(error as Error).message}.`;
    return { ...said, next: `${told.next} ${why}${collect}` };
  } finally {
    clearTimeout(timer);
  }
}
// What throws paid nothing, and is told as well as any other answer.
const tell = (call: Promise<Asked | Accepted>) =>
  call.then(readable, (error: Error) => ({ outcome: "failed", next: `This call paid nothing: ${error.message}` }));

export const instructions = `${rules}\nBuy only reports.`;

export const tools = {
  ask: (url: string) => tell(buyer.ask(url)),
  accept: async (h: string, pays?: string) => {
    const record = buyer.record(h);
    const price = record?.prices.find(({ id }) => id === (pays ?? record.price));
    if (price === undefined || !allowed(price)) {
      return { outcome: "not-allowed", next: "You may not pay this price. Nothing was signed. Ask your owner." };
    }
    return tell(buyer.accept(h, { pays: price.id }));
  },
  continue: (h: string) => tell(buyer.continue(h)),
};
```

The agreement comes as the seller wrote it, with whatever stands hidden in it. Where you show it to an AI, say whose text it
is.

Every answer carries `outcome`, `money` and `next` in words an AI can act on. A call that is made twice, as tool loops do
when an answer is late, pays once.

## What each answer means

`money` says what is known of the money:

| `money` | Means |
|---|---|
| `not-moved` | Nothing that moves money was sent |
| `not-taken` | The seller says that it did not take what was sent |
| `may-have-moved` | Not known |
| `moved` | The seller says that it was paid. Nothing it says later takes this back |

A seller's word does not end what you signed. When a payment was not taken, `until` and `next` say how long it can still be
used: a ledger's until its signature ends, and a card's until the seller's request does.

**From `ask`.** Nothing is signed. `unfinished` lists your earlier purchases of the same thing that are not over, and `next`
warns of them. It does not list what you have bought already: your records do.

| `outcome` | When |
|---|---|
| `agreement-offered` | The agreement was fetched and its hash is H. `h`, `agreement` and `prices` say what is offered |
| `no-payment-needed` | The seller answered without asking for a payment. `response` is its answer |
| `no-agreement` | The seller asks for a payment and offers no agreement. The package does not pay it. `response` is its answer, for your ordinary payment client |
| `seller-declined` | Any other answer |
| `hash-mismatch` | The agreement at the seller's link is not the one H names |
| `agreement-unavailable` | The agreement could not be fetched or is too large, or the offer is broken |
| `cannot-pay` | The seller takes no form of payment that this package and your settings allow |

**From `accept` and `continue`.**

| `outcome` | What you can do |
|---|---|
| `agreed` | Accept again with the `id` of one of `prices`, or leave it. `prices` is empty when the seller asks for nothing that can be read here: contact it, and give it H |
| `bought` | It is paid. Use `response`, and store what it holds. `goods` says whether they are `here`, `gone`, `not-ready`, or `not-given` with this answer. A redirect is `here` too, and is not followed |
| `payment-not-accepted`, `offer` is `open` | Accept the same agreement again, or leave it |
| `payment-not-accepted`, `offer` is `ended` | Ask again, for a new agreement |
| `seller-declined` | The seller's own server refused. The offer is open |
| `still-working` | Continue this purchase |
| `stopped` | Contact the seller and give it H. You can continue later: if the seller then says that nothing was taken, the offer is open again |

`agreedIn` and `paidIn` name the transactions on the public ledger. `reference` is the seller's own name for a card's
payment. `reason` is what the seller said. It is the seller's text, as the prices, the agreement and the goods are.

**Why `continue`, and not `ask` again.** Each ask begins a new sale with a new H, and can be paid as well as the first.
`continue` sends what you already signed, and signs no payment. On an offer that is open again that is a fresh attempt on a
ledger; by card it asks how the sale stands, and pays nothing.

**How long a call takes.** `accept` and `continue` send again until the outcome is known, and of what is bought until the
goods are released, for at most `wait.total`: 300 seconds, unless you set it. `signal` ends them earlier. What was sent goes
on at the seller. The goods are in `response`, and reading them is yours: they can break off, or never end. Then `continue`
collects them again.

**What throws.** `ask` throws when the seller cannot be reached. `accept` and `continue` throw only before they send a payment:
for a wrong H, for a signer, `card` or `save` that fails, or when the time is over. Once a payment was sent, whatever goes
wrong is told as an outcome, with its `reason`.

**A seller that does not send [`LCP-Outcome`](https://github.com/IntegraLedger/lcp-buyer/blob/main/SELLERS.md)** can leave a
purchase at `still-working`. After `until`, what you signed for a ledger can no longer be used: your own account then shows
whether it was taken.

## After a crash

The package keeps purchases in memory, and `forget(h)` drops one. Give it `save`, and it hands you the purchase's record
when something was signed, before it is sent, and again after each answer. **Without a saved record, a purchase that a crash
cut off cannot be continued.**

```ts
import { existsSync, writeFileSync } from "node:fs";
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer, standing } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";

const { records, unreadable } = await readFrom("./purchases");
if (unreadable.length > 0) console.error("These files hold no purchase that can be read:", unreadable);

// When your program starts: give the buyer what was saved. It sends nothing, and `ask` knows what is not over.
const signer = privateKeyToAccount(process.env.BUYER_KEY as `0x${string}`);
const buyer = lcpBuyer({ signer, records, save: saveTo("./purchases") });

// Finish what is in hand, and collect what was paid for and never stored: `bought` does not say that you have the goods, and
// collecting them pays nothing. Leave what was refused, or waits for a decision.
for (const record of records) {
  const goods = `./${record.h}.goods`;
  const { outcome } = standing(record);
  if (outcome === "still-working" || (outcome === "bought" && !existsSync(goods))) {
    const told = await buyer.continue(record);
    console.log(told.h, told.outcome, told.next);
    if (told.outcome === "bought" && told.goods === "here" && told.response !== undefined) {
      writeFileSync(goods, await told.response.bytes());
    }
  }
}
```

- **`standing(record)`** says how a purchase stands, in the words of the tables above.
- **`accept` and `continue` take a record in place of H,** in any process. `asked.record` is one before anything was signed.
  `save` is not called for it: where another process is to accept, save it yourself, by `saveTo` too.
- **`save` can be any function,** and the record is plain JSON. It must never write over a record that holds something signed
  which the new one does not know, or a payment is forgotten and made again. `knows(record, kept)` says whether it does. When
  it does not, throw, as `saveTo` does, and nothing is sent. Read, ask and write in one transaction.
- **A record that was saved counts as sent.** If `save` wrote it and then failed, or took longer than the call, nothing was
  sent, and your program's next start sends it.
- **A record is as good as the goods.** It holds your request's own headers, and whoever has the record of a card's payment
  can collect what was bought. Keep it private, and unchanged.

## What is proved

- **By the ledger:** the buyer's key signed over the hash of exactly this agreement, and when. Whoever holds the
  agreement can check it, with nobody's help.
- **By the second signature, for a card:** the same key put this payment under that agreement. It is not on the ledger,
  so the seller has to keep it.
- **Not proved:** that whoever holds the key is the cardholder, or was allowed to agree for the buyer; that a card was
  charged, which is the seller's word and its processor's; that what was sold is what was agreed.

## Settings

Only `signer` is required: any object with an `address` and `signTypedData`, such as a viem account. An account that is a
contract says `type: "smart"`, as viem's smart accounts do: only its ledger can say whether its signature is good, and the
seller has to take such accounts.

|  | Default |
|---|---|
| `card` | None. Without it, a purchase by card stops at `agreed` |
| `save` | None |
| `records` | None. Records that were saved before: the buyer knows of them, and sends nothing for them |
| `networks`, `tokens` | Every one the seller offers, in the seller's order. A list allows only those, most wanted first |
| `choose` | The first that pays, and otherwise the first that only agrees. A function that picks the price that is shown first |
| `wait` | `{ total: 300, first: 2, most: 30 }` seconds: in all, before the second sending, and the longest between two |
| `usableSeconds` | As long as the seller's offer asks for, which can be a year. A function that gives less: `(shown) => Math.min(shown, 300)` |
| `largestAgreement` | 1,000,000 bytes |
| `allowHttp` | `false`. LCP requires `https` for an agreement |
| `fetch` | The platform's own. Yours can go by a proxy, or add what every request needs |

A few more are in the types, as is each step on its own, for a flow of your own. `price.seconds` shows how long a signature
lives, from your machine's clock. Where a seller refuses a fresh one for its time, look at that clock.

## What it pays

- **On a public ledger:** x402 version 2, the `exact` scheme; and MPP, the `evm` method's `charge` with an
  authorization, where the challenge's `id` and `realm` are made from H. Both on EVM networks, with a token
  that takes EIP-3009 authorizations such as USDC.
- **By card, or in any other way that your `card` can pay,** when the seller asks for it by MPP under an agreement made in
  one of those two.

The package reads no ledger, holds no key, and does not judge the terms.

**For sellers:** [what this package reads and sends](https://github.com/IntegraLedger/lcp-buyer/blob/main/SELLERS.md).

## License

[Apache-2.0](./LICENSE)
