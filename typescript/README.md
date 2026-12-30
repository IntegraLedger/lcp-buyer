# @integraledger/lcp-buyer

For developers of buyer agents: buy from sellers that use the [Legal Context
Protocol](https://legalcontextprotocol.org/) (LCP).

A seller that uses LCP asks the buyer to accept an agreement before it sells. The buyer signs over H, the hash of that
exact agreement, and the signature stands on a public ledger. An ordinary payment client does not do this, so the seller
refuses it. Add this package and the same purchase goes through, paid on the ledger or by card.

```sh
npm install @integraledger/lcp-buyer viem
```

## Buy something

You need an account on an EVM network, such as Base, that holds the token the seller asks for, usually USDC; and the
address of a seller that uses LCP. `ask` signs nothing. `accept` signs the agreement and pays. On [seven other
ledgers](#on-other-ledgers) only the account is made in another way.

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
  console.log(asked.outcome, asked.next, asked.reason);
}
```

It works beside the two protocols by which a server asks for a payment, with the HTTP status 402:
[x402](https://x402.org), which pays on a public ledger, and [MPP](https://mpp.dev), the Machine Payments Protocol,
which pays on a ledger, by card and in other ways. It runs in Node.js 24.22.1 or later, in browsers, and in Workers such
as Cloudflare's, as an ES module. `@integraledger/lcp-buyer/folder`, which keeps files, needs Node.js.

**What you ask for.** `ask` takes what `fetch` takes, and keeps the method, the address, the headers and the body: the
same request goes again with the payment. The agreement's link has to be `https`: for a seller on your own machine, set
`allowHttp`. It follows redirects, as a browser does, but none from `https` to `http`. Whatever else your requests need,
such as a proxy, or such a redirect after all, belongs in the setting `fetch`. On an EVM network the buyer's account
needs the token the seller asks for, and nothing for the ledger's own fee, which the seller pays.

**The price.** A seller can take several: `asked.prices` has every one that you can pay, and `asked.price` is the first
of them. `accept(asked.h)` pays that one, as it was shown last. `accept(asked.h, { pays: price.id })` pays another. The
`id` names the seller's whole request, which is in `price.request`, so nothing is ever paid that you were not shown.
Where several parts of your program ask for the same thing, name the price: another part may have been shown a newer
one.

**One H stands for one thing.** A seller can give the same agreement for two things that it sells. Then it stands for
the one you asked for first, and `ask` for the other gives `agreement-unavailable`, for by that H you would buy the
first. Things are the same when their method, address and body are, whatever their headers. What is new at each asking
makes another thing: a `FormData` body, or a time or a number of the request in its body or address. `forget(h)` drops
the first, and you ask again. After that, do not use what was shown for that H before. While a payment for it can still
be taken, `forget` throws.

**The package has no spending limit.** Compare `network`, `currency` and `amount` in your own code before you accept,
and `to`, the account that is paid, where you know whose it should be. `amount` is in the token's smallest unit, and
`text` is there only for tokens that x402 lists: for any other, nobody here knows what the amount is worth.

## Buy by card

A card's payment stands on no public ledger, so the agreement is made first, by a payment of its own: of nothing on an
EVM network, and of a small amount on a ledger that [cannot move nothing](#what-each-answer-means). You accept twice.
**The first `accept` binds you,** though it pays no price: look in the agreement for what you will owe. The seller then
asks for its price, and the second `accept` names it and pays it.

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
  console.log(asked.outcome, asked.next, asked.reason);
}
```

- **`amount` is in the currency's smallest unit:** `"500"` in `usd` is 5.00 US dollars.
- **Accepting again without a price pays nothing.** It shows the prices as they are now.
- **`card` gives a credential that the seller collects. It must never pay by itself:** a client that moves the money and
  gives back a receipt can pay twice. Give it the answer as it comes, for payment clients check the address in it.
  It can be asked for a credential again, where the one before was never sent: then that one is never sent either.
- **One process at a time** for a purchase by card. On a ledger the token takes each acceptance once; a card does not.
- **A request that does not say when it ends** leaves nobody a time to wait for: `until` is absent, and `forget` drops
  such a payment too. Follow it to its outcome first.
- **On an EVM network the account needs a key, and no money.** On any ledger it needs a key that can sign a text, for
  that puts the payment under the agreement. Where it cannot, as a salted key cannot, `ask` gives `cannot-pay`.

[`example/buy.mjs`](https://github.com/IntegraLedger/lcp-buyer/blob/main/typescript/example/buy.mjs) is a whole program
that buys either way, and continues a purchase after a crash. It needs `mppx` either way.

## Give it to an AI

Put `rules`, a short text, in your agent's instructions, beside your own about what it may buy and from whom. Hold the
limit in code: an AI's instructions are none. Then give it the three calls as tools, whose results it can read:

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

The agreement comes as the seller wrote it, with whatever stands hidden in it. Where you show it to an AI, say whose
text it is.

Every answer carries `outcome`, `money` and `next` in words an AI can act on. A call that is made twice, as tool loops
do when an answer is late, pays once.

## What each answer means

`money` says what is known of the money:

| `money` | Means |
|---|---|
| `not-moved` | Nothing that pays a price was sent |
| `not-taken` | The seller says that it did not take what was sent |
| `may-have-moved` | Not known |
| `moved` | The seller says that it was paid, or, after an answer that was lost or said to wait, that the sale is settled. Nothing it says later takes this back |

A seller's word does not end what you signed. When a payment was not taken, `until` and `next` say how long it can still
be used: a ledger's until its signature ends, and a card's until the seller's request does.

**An agreement alone** moves nothing on an EVM network. A ledger that cannot move nothing moves the small amount that
the offer names. It is no part of the price: `money` stays `not-moved`, `agreedFor` names the amount, and `agreedIn` the
transaction.

**From `ask`.** Nothing is signed. `unfinished` lists your earlier purchases of the same thing that are not over, and
those of which something that you signed can still be taken, with `until` when. `next` says to continue the ones, and to
wait for the others. What you have bought is not listed, unless another payment for it can still be taken: your records
have it.

| `outcome` | When |
|---|---|
| `agreement-offered` | The agreement was fetched and its hash is H. `h`, `agreement` and `prices` say what is offered |
| `no-payment-needed` | The seller answered without asking for a payment. `response` is its answer |
| `no-agreement` | The seller asks for a payment and offers no agreement. The package does not pay it. `response` is its answer, for your ordinary payment client |
| `seller-declined` | Any other answer |
| `hash-mismatch` | The agreement at the seller's link is not the one H names |
| `agreement-unavailable` | The agreement could not be fetched or is too large, the offer is broken, or the agreement stands for another thing that you asked for before |
| `cannot-pay` | The seller takes no form of payment that this package and your settings allow |

**From `accept` and `continue`.**

| `outcome` | What you can do |
|---|---|
| `agreed` | Accept again with the `id` of one of `prices`, or leave it. `prices` is empty when the seller asks for nothing that can be read here: contact it, and give it H |
| `bought` | It is settled: you paid, or the seller gives it for the agreement alone, and `money` says which. Use `response`, and store what it holds. `goods` says whether they are `here`, `gone`, `not-ready`, or `not-given` with this answer. A redirect is `here` too, and is not followed |
| `payment-not-accepted`, `offer` is `open` | Accept the same agreement again, or leave it |
| `payment-not-accepted`, `offer` is `ended` | Ask again, for a new agreement |
| `seller-declined` | The seller's own server refused. The offer is open |
| `still-working` | Continue this purchase |
| `stopped` | Contact the seller and give it H. You can continue later: if the seller then says that nothing was taken, the offer is open again |

`agreedIn` and `paidIn` name the transactions on the public ledger, by the seller's word. `reference` is the seller's
own name for a card's payment. `reason` says why: in the seller's words where it gave any, and else in the package's,
which can quote the seller. What your own `choose` threw stands there too. Read it as the seller's text, as the prices,
the agreement and the goods are.

**Why `continue`, and not `ask` again.** An ask can begin a new sale with a new H, which can be paid as well as the
first. `continue` sends what you already signed, and signs no payment. On an offer that is open again that is a fresh
attempt on a ledger; by card it asks how the sale stands, and pays nothing.

**How long a call takes.** `accept` and `continue` send again until the outcome is known, and of what is bought until
the goods are released, for at most `wait.total`: 300 seconds, unless you set it. `signal` ends them earlier. What was
sent goes on at the seller. The goods are in `response`, and reading them is yours: they can break off, or never end.
Then `continue` collects them again.

**What throws.** `ask` throws when the seller cannot be reached. `accept` and `continue` throw only before they send a
payment: for a wrong H, for the record of another thing than its H stands for here, for a signer, `card` or `save` that
fails, or when the time is over. Once a payment was sent, whatever goes wrong is told as an outcome, with its `reason`.
What was signed before `save` failed is held all the same, for your store can have it: accepting again sends that one.
It goes only when you name its price. A call for another price sends nothing, and its `reason` says which payment is
held and how to drop it.

An error that this package throws has a fixed word as its `code`. What your own functions, the network or the platform
throw comes as it was thrown.

| `code` | What is wrong |
|---|---|
| `no-purchase` | There is no purchase with that H here, or nothing has been signed for it |
| `no-setting` | This buyer has no account on the ledger: no `signer` for an EVM network, or nothing in `ledgers` for another one |
| `would-forget` | A payment would be forgotten that can still be taken. What `saveTo` has in its folder holds something signed that this record does not know, or cannot be read, and nothing is written. Or `forget` was called while a payment is being made, or before its `until` |
| `time-over` | The call's time is over. Your own `signal` gives its own reason |
| `too-many-redirects` | The seller redirected more than 20 times |
| `disagree` | Two things that must be the same are not: a record and what its H stands for here, a record's agreement and its H, a record's price and the offer in it, a payment that `card` gave and the price that was accepted |
| `wrong-signer` | The signature is not made by the key of the signer's address |
| `wrong-version` | The record is of another version of its form |
| `wrong-type`, `bad-form` | What a signer gave, or a record, is not what it has to be |

[`lcp-core`](https://github.com/IntegraLedger/lcp-core) and [`lcp`](https://github.com/IntegraLedger/lcp) refuse by such
words too, and theirs come through as they are: what `card` gives can be `not-json`, for one.

**A seller that does not send [`LCP-Outcome`](https://github.com/IntegraLedger/lcp-buyer/blob/main/SELLERS.md)** can
leave a purchase at `still-working`. After `until`, what you signed for a ledger can no longer be used: your own account
then shows whether it was taken.

## After a crash

The package keeps purchases in memory, and `forget(h)` drops one, once nothing signed for it can be taken any more. Give
it `save`, and it hands you the purchase's record when something was signed, before it is sent, and again after each
answer. **Without a saved record, a purchase that a crash cut off cannot be continued.**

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

// Finish what is in hand, and collect what was paid for and never stored: `bought` does not say that you have the
// goods, and collecting them pays nothing. Leave what was refused, or waits for a decision.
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
- **`accept` and `continue` take a record in place of H,** in any process. `asked.record` is one before anything was
  signed. `save` is not called for it: where another process is to accept, save it yourself, by `saveTo` too.
- **`save` can be any function,** and the record is plain JSON. It must never write over a record that holds something
  signed which the new one does not know, or a payment is forgotten and made again. `knows(record, kept)` says whether
  it does. When it does not, throw, as `saveTo` does, and nothing is sent. **Read, ask and write in one step that no
  other process can come between:** a transaction that locks H, also where the store holds nothing for it yet. Of two
  processes that sign for one H at the same time, only one may be saved. Where a ledger takes a second payment for that
  H, both would be paid.
- **`saveTo` does that by a hard link,** which every usual disk has. A folder without them, such as one on a FAT stick,
  gives an error, and nothing is sent.
- **A record that was saved counts as sent.** If `save` wrote it and then failed, or took longer than the call, nothing
  was sent, and your program's next start sends it.
- **A record is as good as the goods.** It holds your request's own headers, and whoever has the record of a card's
  payment can collect what was bought. Keep it private, and unchanged: one that is not whole, or whose price is not the
  one that the offer in it asks, is refused. That finds a file that was spoiled. Whoever can write to your store can
  have you pay.

## On other ledgers

Beside EVM networks the package pays on the ledgers below, each through an entry of its own: a program loads only those
that it uses. You give an account for each, by its network: `ledgers: { "hedera:testnet": account }`. An account has
your `address`, `facts`, which gives what only the ledger or you can know, and your own functions that sign. The package
builds each payment, reads it back once it is signed, and sends it only when H, the payee, the amount and the token are
what you accepted.

| Ledger | Protocol | Entry | Install beside it | In a bundle |
|---|---|---|---|---|
| Hedera | x402 | `@integraledger/lcp-buyer/hedera` | `@hiero-ledger/proto` | 1.1 MB more, nearly all of it that library |
| Tempo | MPP | `@integraledger/lcp-buyer/tempo` | nothing | 14 KB more |
| Stellar | x402 | `@integraledger/lcp-buyer/stellar` | `@stellar/stellar-sdk` | 638 KB more, nearly all of it that library |
| XRP Ledger | x402 | `@integraledger/lcp-buyer/xrpl` | `ripple-address-codec`, `ripple-binary-codec` | 206 KB more, nearly all of it those libraries |
| Algorand | x402 | `@integraledger/lcp-buyer/algorand` | `algorand-msgpack` | 55 KB more |
| Cardano | x402 | `@integraledger/lcp-buyer/cardano` | nothing | 40 KB more |
| Solana | x402, MPP | `@integraledger/lcp-buyer/solana` | `@solana/kit` | 73 KB more |

**One agreement is signed once.** These ledgers take a second payment for the same H, and an EVM token does not. So the
package signs one payment for one H, and accepting again sends that same one. Once its time is over, `offer` is `ended`:
ask again. Another price of that agreement is not signed. Until then `forget` throws, and a new agreement for the same
thing can pay twice.

**Use a key of its own on each network,** and keep your machine's clock right. With a clock that is ahead, a payment
lives so much longer than the package says.

### Hedera

```sh
npm install @integraledger/lcp-buyer viem @hiero-ledger/proto @noble/curves@1.9.1 @noble/hashes@1.8.0
```

```ts
import { secp256k1 } from "@noble/curves/secp256k1";
import { keccak_256 } from "@noble/hashes/sha3";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";
import { hedera, type Key, type Signature } from "@integraledger/lcp-buyer/hedera";

const secret = Buffer.from(process.env.HEDERA_KEY as string, "hex"); // an ECDSA key, 32 bytes
const key = { kind: "ecdsaSecp256k1", publicKey: secp256k1.getPublicKey(secret, true) } satisfies Key;
const signed = (bytes: Uint8Array): Signature[] => [
  { ...key, signature: secp256k1.sign(keccak_256(bytes), secret).toCompactRawBytes() },
];

const account = hedera({
  address: process.env.HEDERA_ACCOUNT as string, // such as 0.0.5005
  key,
  // The nodes that may be given the payment, and the highest fee, which the seller's side pays: 1 HBAR.
  facts: async () => ({ nodes: ["0.0.3", "0.0.4", "0.0.5"], maxFee: 100_000_000n }),
  sign: async (bodies) => bodies.map(signed),
  signText: async (text) => signed(Buffer.from(`\x19Hedera Signed Message:\n${Buffer.byteLength(text)}${text}`)),
});
const buyer = lcpBuyer({ ledgers: { "hedera:testnet": account }, save: saveTo("./purchases") });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency); // 0.0.0 is HBAR itself, in tinybars
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **The ledger has your account's key, and a payment does not show it.** So `key` says it, and a payment that this key
  did not sign is never sent. It is an ed25519 or an ECDSA key, or a list, of which so many must sign. Where you cannot
  say it, write `"unknown"`: then nobody has shown that a signature is your account's until the ledger takes it.
- **A payment lives for 170 seconds at the most,** however long the offer allows: the ledger takes none that is made for
  more than 180, and it begins ten seconds ago, for a clock that is a little ahead.
- **The seller's side pays the ledger's fee.** An offer that would have your own account pay it is `cannot-pay`.
- **A token has to be associated with your account,** as with the seller's.

### Tempo

```ts
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";
import { tempo } from "@integraledger/lcp-buyer/tempo";

const key = privateKeyToAccount(process.env.TEMPO_KEY as `0x${string}`);
const account = tempo({
  address: key.address,
  // The highest fee: these two make 0.008 of a dollar. The seller's side pays it, unless its offer says otherwise.
  facts: async () => ({ maxFeePerGas: 40_000_000_000n, gasLimit: 200_000n }),
  sign: (hash) => key.sign({ hash }),
  signTypedData: (typedData) => key.signTypedData(typedData),
});
const buyer = lcpBuyer({ ledgers: { "eip155:42431": account }, save: saveTo("./purchases") }); // the test network

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency);
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **Where the seller does not pay the ledger's fee, you do,** in a token that your account holds: `facts` is asked with
  `feePayer: false`, and has to name a `feeToken`. Without one nothing is signed. The fee is never more than
  `maxFeePerGas` times `gasLimit`, divided by 10^12, in the token's smallest unit.
- **A payment lives for 290 seconds at the most:** the ledger takes none that ends more than 300 seconds from now.
- **An account whose owners can be replaced** says `type: "smart"`, and needs a `gasLimit` of some 1,200,000. Only the
  ledger can say whether its owners signed. An account that signs by a passkey or by an access key cannot pay here.

### Stellar

```sh
npm install @integraledger/lcp-buyer viem @stellar/stellar-sdk
```

```ts
import { Keypair, hash } from "@stellar/stellar-sdk";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";
import { stellar } from "@integraledger/lcp-buyer/stellar";

const key = Keypair.fromSecret(process.env.STELLAR_SECRET as string);
// The number of the present ledger. Any node of the network says it.
async function presentLedger(): Promise<number> {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" });
  const headers = { "content-type": "application/json" };
  const answer = await fetch("https://soroban-testnet.stellar.org", { method: "POST", headers, body });
  return ((await answer.json()) as { result: { sequence: number } }).result.sequence;
}
const account = stellar({
  address: key.publicKey(),
  facts: async () => ({ ledger: await presentLedger() }),
  sign: async (bytes) => key.sign(hash(bytes)),
  signText: async (text) => key.sign(hash(new TextEncoder().encode(`Stellar Signed Message:\n${text}`))),
});
const buyer = lcpBuyer({ ledgers: { "stellar:testnet": account }, save: saveTo("./purchases") });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency);
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **A payment ends with a ledger's number, and not at a time.** The package counts five seconds a ledger, which is the
  network's habit. `until` is twice as far away, for room, and `untilIsEstimated` says that it is no promise. Look at
  your account before you buy again.
- **An account that is a contract** (`C…`) says `type: "smart"`. Its `sign` gives what the contract's code takes for a
  signature, as an `ScVal` in the ledger's encoding, and it needs no `signText`. Only the ledger can say whether its
  signature is good.
- **The token is named by its contract,** XLM too. For any other than XLM your account needs a trustline.

### The XRP Ledger

```sh
npm install @integraledger/lcp-buyer viem ripple-address-codec ripple-binary-codec ripple-keypairs
```

```ts
import { deriveAddress, deriveKeypair, sign } from "ripple-keypairs";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";
import { xrpl } from "@integraledger/lcp-buyer/xrpl";

const key = deriveKeypair(process.env.XRPL_SEED as string);
const address = deriveAddress(key.publicKey);
const bytesIn = (hex: string) => new Uint8Array(Buffer.from(hex, "hex"));

// The account's next number, and that of the present ledger. Any node of the network says them.
async function present(): Promise<{ number: number; ledger: number }> {
  const params = [{ account: address, ledger_index: "current", api_version: 2 }];
  const body = JSON.stringify({ method: "account_info", params });
  const headers = { "content-type": "application/json" };
  const answer = await fetch("https://s.altnet.rippletest.net:51234", { method: "POST", headers, body });
  const { result } = (await answer.json()) as {
    result: { account_data: { Sequence: number }; ledger_current_index: number };
  };
  return { number: result.account_data.Sequence, ledger: result.ledger_current_index };
}
const account = xrpl({
  address,
  publicKey: bytesIn(key.publicKey),
  facts: async () => ({ ...(await present()), fee: 12n }), // the ledger's fee, in drops: a millionth of an XRP each
  sign: async (bytes) => bytesIn(sign(Buffer.from(bytes).toString("hex"), key.privateKey)),
});
const buyer = lcpBuyer({ ledgers: { "xrpl:1": account }, save: saveTo("./purchases") }); // the test network

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency); // XRP is counted in drops
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **You pay the ledger's fee,** beside the price: `next` says so before you accept, and `facts` says how much at the
  most.
- **One payment at a time for an account.** Each uses up the account's next number. While one is on its way, another by
  the same number cannot land, and whatever else the account sends makes this one void. A seller can ask for a ticket
  instead: then `facts` is asked with `byTicket: true`, and gives a ticket's number.
- **A payment ends with a ledger's number,** at five seconds each, and `until` is an estimate, as on Stellar.
- **`isRegularKey: true`** says that the key which signs is not the one that the address is made of. Only the ledger can
  say whether the account lets it sign. Several keys for one payment are not taken.
- **A currency that somebody issues** has an `amount` with decimals, such as `0.25`, and `request.extra.issuer` says
  whose it is. Look at that before you accept: anyone can issue a `USD`.

### Algorand

```sh
npm install @integraledger/lcp-buyer viem algorand-msgpack @noble/curves@1.9.1
```

```ts
import { ed25519 } from "@noble/curves/ed25519";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { algorand } from "@integraledger/lcp-buyer/algorand";
import { saveTo } from "@integraledger/lcp-buyer/folder";

const secret = Buffer.from(process.env.ALGORAND_KEY as string, "hex"); // the account's ed25519 key, 32 bytes

// The present round, and the ledger's least fee. Any node of the network says both.
async function present(): Promise<{ round: number; fee: bigint }> {
  const answer = await fetch("https://testnet-api.algonode.cloud/v2/transactions/params");
  const said = (await answer.json()) as { "last-round": number; "min-fee": number };
  return { round: said["last-round"], fee: BigInt(said["min-fee"]) };
}
const account = algorand({
  address: process.env.ALGORAND_ACCOUNT as string,
  facts: present,
  sign: async (bytes) => ed25519.sign(bytes, secret),
});
const testnet = "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe";
const buyer = lcpBuyer({ ledgers: { [testnet]: account }, save: saveTo("./purchases") });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency); // the asset's number
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **An asset is paid with, and never the Algo itself.** Your account has to have opted in to it, as the seller's.
- **The seller's side pays the ledger's fee** where its offer names a `feePayer`. Where it names none you pay it: the
  least fee, once.
- **A payment ends with a round,** at three seconds each, and `until` is an estimate, as on Stellar.
- **`signedBy`** names another account whose key signs, where yours lets it. **`saltedKey`** is for a key such as
  Falcon's. Only the ledger can say whether either signs for the account. A salted key can prove no text. So a seller
  that asks for a proof before it gives goods again gives none: store what you buy. And an agreement alone is
  `cannot-pay`, for its payment is put under it by a text.

### Solana

```sh
npm install @integraledger/lcp-buyer viem @solana/kit
```

```ts
import { address, createKeyPairSignerFromBytes, createSolanaRpc, signBytes } from "@solana/kit";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { saveTo } from "@integraledger/lcp-buyer/folder";
import { solana } from "@integraledger/lcp-buyer/solana";

// What `solana-keygen` writes: 64 numbers.
const wallet = await createKeyPairSignerFromBytes(Uint8Array.from(JSON.parse(process.env.SOLANA_KEY as string)));
const node = createSolanaRpc("https://api.devnet.solana.com");

const account = solana({
  address: wallet.address,
  facts: async ({ token }) => {
    const latest = await node.getLatestBlockhash({ commitment: "confirmed" }).send();
    const supply = await node.getTokenSupply(address(token)).send();
    return { blockhash: latest.value.blockhash, decimals: supply.value.decimals };
  },
  sign: async (bytes) => signBytes(wallet.keyPair.privateKey, bytes),
});
const devnet = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const buyer = lcpBuyer({ ledgers: { [devnet]: account }, save: saveTo("./purchases") });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency); // the token's mint
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **A payment lives for about half a minute,** whatever the offer says: for 150 blocks after its blockhash, which took
  32 to 36 seconds when we measured it in December 2026. So `facts` asks for the blockhash each time, at `confirmed`,
  and a program signs, not a person.
- **A signature that comes later than that pays nothing, and the agreement is used up:** ask again, for a new one.
  `until` is an estimate, at 80 seconds. A price that is to live for less than 40 is an error, for a payment cannot be
  made shorter.
- **A token pays, and never SOL itself:** one of the Token program, and none of Token-2022. It goes from your account's
  own token account to the seller's, which both have to exist.
- **The seller's side pays the ledger's fee.** An offer that would have your own account pay it is `cannot-pay`.
- **`sign` signs the bytes as they stand.** A wallet that puts something of its own into a transaction cannot be used:
  what it signs is another payment, and is not sent.
- **In a Worker** `@solana/kit` needs a compatibility date of 2026-08-04 or later, or the flag `nodejs_compat`. A web
  page has to be served by `https`.

### Cardano

```sh
npm install @integraledger/lcp-buyer viem @noble/curves@1.9.1
```

```ts
import { ed25519 } from "@noble/curves/ed25519";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { cardano, type CardanoFacts } from "@integraledger/lcp-buyer/cardano";
import { saveTo } from "@integraledger/lcp-buyer/folder";

const secret = Buffer.from(process.env.CARDANO_KEY as string, "hex"); // the address's ed25519 key, 32 bytes
const address = process.env.CARDANO_ACCOUNT as string; // addr_test1…

// What the account holds, and the ledger's own numbers. Any indexer of the network says both; this is Koios.
type Token = { policy_id: string; asset_name: string | null; quantity: string };
type Held = { tx_hash: string; tx_index: number; value: string; asset_list: Token[] | null };
type Output = Held & { datum_hash: unknown; inline_datum: unknown; reference_script: unknown };
type Rates = { min_fee_a: number; min_fee_b: number; coins_per_utxo_size: string };
async function held(): Promise<CardanoFacts> {
  const koios = "https://preprod.koios.rest/api/v1";
  const headers = { "content-type": "application/json" };
  const body = JSON.stringify({ _addresses: [address], _extended: true });
  const outputs = (await (await fetch(`${koios}/address_utxos`, { method: "POST", headers, body })).json()) as Output[];
  const [rates] = (await (await fetch(`${koios}/epoch_params?limit=1`)).json()) as [Rates];
  const isPlain = (one: Output) => !one.datum_hash && !one.inline_datum && !one.reference_script;
  const tokens = (all: Token[] | null) =>
    (all ?? []).map((one) => [`${one.policy_id}.${one.asset_name ?? ""}`, BigInt(one.quantity)] as const);
  return {
    unspent: outputs.filter(isPlain).map((one) => ({
      id: `${one.tx_hash}#${one.tx_index}`,
      holds: { lovelace: BigInt(one.value), ...Object.fromEntries(tokens(one.asset_list)) },
    })),
    rates: {
      fee: BigInt(rates.min_fee_b),
      feePerByte: BigInt(rates.min_fee_a),
      coinPerByte: BigInt(rates.coins_per_utxo_size),
    },
  };
}
const account = cardano({
  address,
  publicKey: ed25519.getPublicKey(secret),
  facts: held,
  sign: async (bytes) => ed25519.sign(bytes, secret),
});
const buyer = lcpBuyer({ ledgers: { "cardano:preprod": account }, save: saveTo("./purchases") });

const asked = await buyer.ask("https://seller.example/report");
if (asked.outcome !== "agreement-offered") throw new Error(`${asked.outcome}: ${asked.reason}`);
console.log(asked.agreement.text, asked.price.amount, asked.price.currency); // lovelace, a millionth of an ADA
const result = await buyer.accept(asked.h);
if (result.outcome === "bought") console.log(await result.response?.text());
else console.log(result.outcome, result.next, result.reason);
```

- **You pay the ledger's fee,** about 0.17 ADA, and `next` says so. The package makes the whole transaction: it spends
  outputs that your account holds, and the rest comes back to `address`.
- **A price in a token takes a little ADA with it,** about 1.2, which the seller gets: this ledger holds no token
  without. Look for that before you accept a small price.
- **One payment on its way at a time,** unless `facts` leaves out the outputs that another one spends. Of two that spend
  the same, only one can land.
- **`until` is two minutes after the payment's own end.** That is when the ledger takes it no more, and a block from
  before it can be seen a little later.
- **A key that comes from a wallet's words is an extended one,** of 64 bytes. Have the library that made it sign, and
  not the one above. An account that a script holds is not taken.

## What is proved

- **By the ledger:** the buyer's key signed over the hash of exactly this agreement, and when. Whoever holds the
  agreement can check it, with nobody's help.
- **By the second signature, for a card:** the same key put this payment under that agreement. It is not on the ledger,
  so the seller has to keep it.
- **Not proved:** that whoever holds the key is the cardholder, or was allowed to agree for the buyer; that a card was
  charged, which is the seller's word and its processor's; that what was sold is what was agreed.

## Settings

`signer` pays on EVM networks: any object with an `address` and `signTypedData`, such as a viem account. Without it
their prices are `cannot-pay`, with the reason. An account that is a contract says `type: "smart"`, as viem's smart
accounts do: only its ledger can say whether its signature is good, and the seller has to take such accounts.

It is asked to sign three kinds of typed data, and no other. `ask` signs none of them.

| `primaryType` | What it is |
|---|---|
| `TransferWithAuthorization` | A payment on a ledger, or an agreement alone, whose `value` is 0 |
| `PayUnderAgreement` | H together with a card's payment |
| `CollectAgain` | A proof that you hold the key, when a seller asks for one before it gives goods again. It moves nothing |

|  | Default |
|---|---|
| `ledgers` | None. Your accounts on other ledgers, by network |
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

A few more are in the types, as is each step on its own, for a flow of your own. `price.seconds` shows how long a
signature lives, from your machine's clock. Where a seller refuses a fresh one for its time, look at that clock.

## What it pays

- **On a public ledger:** x402 version 2, the `exact` scheme; and MPP, the `evm` method's `charge` with an
  authorization, where the challenge's `id` and `realm` are made from H. Both on EVM networks, with a token
  that takes EIP-3009 authorizations such as USDC.
- **On other ledgers:** as [above](#on-other-ledgers).
- **By card, or in any other way that your `card` can pay,** when the seller asks for it by MPP under an agreement made
  in one of those two.

**In a web page,** the browser stands between you and the seller. A seller at another address has to allow your page by
CORS, and so has the address of its agreements. In a request: `PAYMENT-SIGNATURE`, `Authorization`,
`LCP-Payment-Signature` and `CONTROL-PROOF`, beside your own headers. In an answer: `PAYMENT-REQUIRED`,
`WWW-Authenticate`, `PAYMENT-RESPONSE`, `Payment-Receipt`, `LCP-Outcome` and `Date`. And a page is not told where a
redirect leads. So `ask` gives `seller-declined` for one, and where a payment is answered by one the purchase stays
`still-working`, though it may be paid.

Any seller will do that puts H where [`@integraledger/lcp`](https://github.com/IntegraLedger/lcp) puts it, and answers
as its payment protocol has it. Some sellers say more than that, and the package reads it:
[what it reads and sends](https://github.com/IntegraLedger/lcp-buyer/blob/main/SELLERS.md) is on a page for them.

The package reads no ledger, holds no key, and does not judge the terms.

## License

[Apache-2.0](./LICENSE)
