// Every outcome of the table, and every way a purchase can go wrong, against a stand-in seller. What is signed, what the card
// is asked for and what is charged are counted: the counts are what a buyer's money rests on.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { decodeChallengeHeader, encodeCredentialHeader } from "@integraledger/lcp/protocols/mpp";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { NETWORK, TOKEN, openSeller } from "./seller.mjs";

/** A buyer whose key and card are counted, and a seller of its own. */
async function meet(t, { seller: selling, ...options } = {}) {
  const seller = await openSeller(selling);
  t.after(seller.close);
  const count = { TransferWithAuthorization: 0, PayUnderAgreement: 0, CollectAgain: 0, card: 0 };
  const key = privateKeyToAccount(generatePrivateKey());
  const signer = {
    address: key.address,
    signTypedData: (typed) => {
      count[typed.primaryType]++;
      return key.signTypedData(typed);
    },
  };
  const card = async (asked) => {
    const challenge = decodeChallengeHeader(asked.headers.get("WWW-Authenticate"));
    return encodeCredentialHeader({ challenge, payload: { spt: `token-${++count.card}` } });
  };
  const saved = [];
  const settings = {
    signer,
    card,
    allowHttp: true,
    wait: { total: 5, first: 0.02, most: 0.1 },
    save: (one) => void saved.push(one),
  };
  const buyer = lcpBuyer({ ...settings, ...options });
  return { seller, count, signer, saved, buyer, settings };
}

/** The same, with an agreement by MPP accepted once. */
async function agreed(t, options) {
  const all = await meet(t, options);
  const { h } = await all.buyer.ask(`${all.seller.url}/mpp`);
  const first = await all.buyer.accept(h);
  assert.equal(first.outcome, "agreed");
  return { ...all, h, first };
}

const is = ({ outcome, offer, money }, ...expected) => assert.deepEqual([outcome, offer, money], expected);
const isBought = (told) => is(told, "bought", undefined, "moved");

describe("asking", { concurrency: true }, () => {
  const cases = [
    ["a seller that asks for nothing", "/free", {}, "no-payment-needed"],
    ["a seller that does not sell", "/closed", {}, "seller-declined"],
    ["a payment asked for with no agreement", "/plain", {}, "no-agreement"],
    ["an agreement that is not the one H names", "/mpp", { seller: { agreement: "changed" } }, "hash-mismatch"],
    ["an agreement that cannot be fetched", "/x402", { seller: { agreement: "lost" } }, "agreement-unavailable"],
    ["a link that is not https", "/x402", { allowHttp: false }, "agreement-unavailable"],
    ["another network wanted", "/mpp", { networks: ["eip155:1"] }, "cannot-pay"],
  ];
  for (const [what, path, options, outcome] of cases) {
    it(what, async (t) => {
      const { seller, buyer, count } = await meet(t, options);
      is(await buyer.ask(seller.url + path), outcome, undefined, "not-moved");
      assert.equal(count.TransferWithAuthorization, 0);
    });
  }
});

describe("paying on a public ledger", { concurrency: true }, () => {
  for (const protocol of ["x402", "mpp"]) {
    const onLedger = { sells: "on-ledger" };

    it(`${protocol}: bought in one accept, and collected again with a proof`, async (t) => {
      const { seller, buyer, count } = await meet(t, { seller: onLedger });
      const asked = await buyer.ask(`${seller.url}/${protocol}`);
      assert.equal(asked.price.text, "0.01 USDC");
      const bought = await buyer.accept(asked.h);
      isBought(bought);
      assert.equal(await bought.response.text(), "the report\n");
      assert.equal(bought.paidIn.network, NETWORK);
      isBought(await buyer.continue(asked.h));
      assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 0, CollectAgain: 1, card: 0 });
    });

    it(`${protocol}: the answer is lost: the same payment again`, async (t) => {
      let lost = false;
      const losing = async (url, init) => {
        const response = await fetch(url, init);
        if (lost || response.headers.get("LCP-Outcome") !== "settled") return response;
        lost = true;
        throw new Error("the connection was lost");
      };
      const { seller, buyer, count } = await meet(t, { seller: onLedger, fetch: losing });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      isBought(await buyer.accept(h));
      assert.equal(count.TransferWithAuthorization, 1);
      assert.equal(seller.ledger.size, 1);
    });

    it(`${protocol}: no funds: the offer stays open, for the same agreement and price`, async (t) => {
      const { seller, buyer } = await meet(t, { seller: { ...onLedger, funded: false } });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
      seller.funded = true;
      isBought(await buyer.accept(h));
      assert.equal(seller.ledger.size, 1);
    });
  }

  it("the price has changed since it was shown: nothing is signed", async (t) => {
    const { seller, buyer, count } = await meet(t, { seller: { sells: "on-ledger", funded: false } });
    const { h } = await buyer.ask(`${seller.url}/mpp`);
    seller.units = "20000";
    await buyer.accept(h);
    await assert.rejects(buyer.accept(h), /no way to pay that this call allows/);
    assert.equal(count.TransferWithAuthorization, 1);
  });

  it("a seller that sells either way: on the ledger outright, unless the buyer chooses the agreement", async (t) => {
    const { seller, buyer, settings } = await meet(t, { seller: { sells: "either" } });
    for (const protocol of ["x402", "mpp"]) {
      const asked = await buyer.ask(`${seller.url}/${protocol}`);
      assert.equal(asked.price.text, "0.01 USDC");
      isBought(await buyer.accept(asked.h));
    }
    const choosing = lcpBuyer({ ...settings, choose: (options) => options.find(({ agreesOnly }) => agreesOnly) });
    const { h } = await choosing.ask(`${seller.url}/mpp`);
    is(await choosing.accept(h), "agreed", "open", "not-moved");
  });

  it("`save` fails: nothing is sent", async (t) => {
    const { seller, buyer } = await meet(t, {
      seller: { sells: "on-ledger" },
      save: async () => assert.fail("the disk is full"),
    });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    await assert.rejects(buyer.accept(h), /the disk is full/);
    assert.equal(seller.ledger.size, 0);
  });

  it("x402: with no LCP-Outcome, a refusal of a payment sent twice is not plain: the first may be the reason", async (t) => {
    let cut = false;
    const cutting = async (url, init) => {
      if (cut || !new Headers(init?.headers).has("PAYMENT-SIGNATURE")) return fetch(url, init);
      cut = true;
      throw new Error("the connection was lost");
    };
    const { seller, buyer } = await meet(t, {
      seller: { sells: "on-ledger", words: false, funded: false },
      fetch: cutting,
    });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    is(await buyer.accept(h, { wait: { total: 0.2 } }), "still-working", undefined, "may-have-moved");
  });

  it("a signer that signs with another key than its address: an error, and nothing sent", async (t) => {
    const key = privateKeyToAccount(generatePrivateKey());
    const signer = { address: TOKEN, signTypedData: (typed) => key.signTypedData(typed) };
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, signer });
    const { h } = await buyer.ask(`${seller.url}/mpp`);
    await assert.rejects(buyer.accept(h));
    assert.equal(seller.ledger.size, 0);
  });

  it("x402: a seller that sends no LCP-Outcome is read by x402's own answer", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger", words: false, funded: false } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    seller.funded = true;
    isBought(await buyer.accept(h));
  });
});

describe("paying by card", { concurrency: true }, () => {
  it("the first accept agrees and pays nothing, and the second pays the price shown", async (t) => {
    const { seller, buyer, count, saved } = await meet(t);
    const asked = await buyer.ask(`${seller.url}/mpp`);
    assert.deepEqual([asked.price.amount, asked.price.asset], ["0", TOKEN]);
    assert.match(asked.next, /signs the agreement alone/);
    const first = await buyer.accept(asked.h);
    is(first, "agreed", "open", "not-moved");
    assert.deepEqual(first.prices, [{ amount: "500", currency: "usd", method: "stripe" }]);
    assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 0, CollectAgain: 0, card: 0 });
    const bought = await buyer.accept(asked.h);
    isBought(bought);
    assert.deepEqual([bought.reference, bought.paidIn, bought.agreedIn], ["charge-1", undefined, first.agreedIn]);
    assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 1, CollectAgain: 0, card: 1 });
    assert.deepEqual(
      saved.map(({ signed }) => signed.does),
      ["agrees", "pays-by-card"],
    );
  });

  it("the goods are collected again with nothing signed and nothing charged", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    isBought(await buyer.accept(h));
    const before = { ...count };
    isBought(await buyer.continue(h));
    assert.deepEqual([count, seller.charges], [before, 1]);
  });

  it("the card is refused: the next accept makes another payment", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    seller.plan = ["refused"];
    const refused = await buyer.accept(h);
    is(refused, "payment-not-accepted", "open", "not-taken");
    assert.match(refused.next, /No public ledger shows this payment/);
    isBought(await buyer.accept(h));
    assert.deepEqual([count.card, seller.charges], [2, 1]);
  });

  it("another key's signature is refused", async (t) => {
    const { seller, buyer, h } = await agreed(t);
    const signer = privateKeyToAccount(generatePrivateKey());
    is(await buyer.accept(h, { signer }), "payment-not-accepted", "open", "not-taken");
    assert.equal(seller.charges, 0);
    isBought(await buyer.accept(h));
  });

  it("the answer is lost after the charge: the same credential and signature again, and one charge", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    seller.plan = ["lost"];
    isBought(await buyer.accept(h));
    assert.equal(seller.cards.length, 2);
    assert.deepEqual(seller.cards[0], seller.cards[1]);
    assert.deepEqual([seller.charges, count.card, count.PayUnderAgreement, count.CollectAgain], [1, 1, 1, 0]);
  });

  it("a seller that says `ended` of a sale its card has settled: the money may have moved", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    seller.plan = ["lost", "says-ended", "says-ended"];
    is(await buyer.accept(h), "stopped", undefined, "may-have-moved");
    is(await buyer.accept(h), "stopped", undefined, "may-have-moved");
    assert.equal(count.card, 1);
    isBought(await buyer.continue(h));
    assert.equal(seller.charges, 1);
  });

  it("the offer is over before the card is sent", async (t) => {
    const { seller, buyer, h } = await agreed(t);
    seller.sales.get(h).state = "ended";
    is(await buyer.accept(h), "payment-not-accepted", "ended", "not-taken");
    is(await buyer.accept(h), "payment-not-accepted", "ended", "not-taken");
  });

  it("the price has changed: it is shown, and paid only when accepted again", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    seller.plan = ["refused"];
    await buyer.accept(h);
    seller.cents = "700";
    const changed = await buyer.accept(h);
    is(changed, "agreed", "open", "not-moved");
    assert.deepEqual([changed.prices[0].amount, count.card], ["700", 1]);
    isBought(await buyer.accept(h));
  });

  it("the seller's request is over: it is asked for again, and a new price is shown before it is paid", async (t) => {
    let ahead = 0;
    const { seller, buyer, h, count } = await agreed(t, { clock: () => Date.now() + ahead });
    ahead = 120_000;
    seller.cents = "700";
    is(await buyer.accept(h), "agreed", "open", "not-moved");
    assert.equal(count.card, 0);
  });

  it("a purchase that settled stays settled, whatever is said of it later", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    isBought(await buyer.accept(h));
    seller.plan = ["refused"];
    is(await buyer.continue(h), "payment-not-accepted", "open", "not-taken");
    isBought(await buyer.accept(h));
    assert.deepEqual([count.card, seller.charges], [1, 1]);
  });

  it("an agent agrees and leaves, and another process pays what was shown", async (t) => {
    const { seller, buyer, h, settings, count } = await agreed(t);
    assert.deepEqual((await buyer.ask(`${seller.url}/mpp`)).unfinished, []);
    const record = JSON.parse(JSON.stringify(buyer.record(h)));
    isBought(await lcpBuyer(settings).accept(record));
    assert.equal(count.TransferWithAuthorization, 1);
  });

  it("from the record saved before the agreement was sent: the prices are shown first", async (t) => {
    const { seller, saved, settings, h } = await agreed(t);
    const later = lcpBuyer(settings);
    is(await later.accept(saved[0]), "agreed", "open", "not-moved");
    assert.equal(seller.cards.length, 0);
    isBought(await later.accept(h));
  });

  it("the program ends after the card was sent: continued from its record, with nothing signed again", async (t) => {
    const { seller, buyer, h, saved, settings } = await agreed(t);
    seller.plan = ["lost"];
    is(await buyer.accept(h, { wait: { total: 0.2, first: 5 } }), "still-working", undefined, "may-have-moved");
    const never = () => assert.fail("nothing is to be signed or paid again");
    const later = lcpBuyer({
      ...settings,
      signer: { address: settings.signer.address, signTypedData: never },
      card: never,
    });
    await assert.rejects(later.continue({ ...saved[0], signed: undefined }), /nothing has been signed/);
    seller.plan = ["says-ended"];
    is(await later.continue(saved[1]), "stopped", undefined, "may-have-moved");
    isBought(await later.continue(h));
    assert.equal(seller.charges, 1);
  });

  it("a seller that asks for another card in its answer to the first", async (t) => {
    const { seller, buyer, h, count } = await agreed(t);
    seller.plan = ["owed", "refused"];
    is(await buyer.accept(h), "agreed", "open", "not-moved");
    is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    isBought(await buyer.accept(h));
    assert.deepEqual([count.card, seller.cards.length, seller.charges], [3, 3, 1]);
  });

  it("the agreement alone, while the card is being charged: only the seller knows", async (t) => {
    const { seller, buyer, h, saved, settings } = await agreed(t);
    seller.plan = ["slow", "slow", "slow"];
    is(await buyer.accept(h, { wait: { total: 0.2, first: 5 } }), "still-working", undefined, "may-have-moved");
    const other = lcpBuyer(settings);
    is(await other.accept(saved[0], { wait: { total: 0.2 } }), "still-working", undefined, "may-have-moved");
    const waiting = lcpBuyer(settings).accept(saved[0], { wait: { first: 0.3 } });
    await new Promise((resolve) => setTimeout(resolve, 100));
    seller.plan = [];
    isBought(await buyer.continue(h));
    is(await waiting, "stopped", undefined, "may-have-moved");
    is(await other.accept(h), "stopped", undefined, "may-have-moved");
  });

  it("a seller that asks for no signature", async (t) => {
    const { buyer, h } = await agreed(t, { seller: { wants: false } });
    isBought(await buyer.accept(h));
  });

  it("a seller that sends no LCP-Outcome for a card: a refusal is not taken for one, and a receipt is", async (t) => {
    const silent = async (url, init) => {
      const { body, status, headers } = await fetch(url, init);
      const left = [...headers].filter(
        ([name]) => name !== "lcp-outcome" || !new Headers(init.headers).has("LCP-Payment-Signature"),
      );
      return new Response(body, { status, headers: left });
    };
    const { seller, buyer, h } = await agreed(t, { fetch: silent });
    seller.plan = ["refused"];
    is(await buyer.accept(h, { wait: { total: 0.2, first: 5 } }), "still-working", undefined, "may-have-moved");
    isBought(await buyer.continue(h));
  });

  it("no `card`: the prices, and what is missing", async (t) => {
    const { seller, buyer, h, first, settings } = await agreed(t, { card: undefined });
    assert.equal(first.prices.length, 1);
    assert.match(first.next, /`card` is not set/);
    seller.plan = ["refused"];
    await buyer.accept(h, { card: settings.card });
    seller.cents = "700";
    const changed = await buyer.accept(h, { card: settings.card });
    assert.match(changed.next, /compare them with the agreement/);
    isBought(await buyer.accept(h, { card: settings.card }));
  });

  it("an agreement by x402, whose seller asks for nothing here", async (t) => {
    const { seller, buyer } = await meet(t);
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const told = await buyer.accept(h);
    is(told, "agreed", "open", "not-moved");
    assert.deepEqual([told.prices, told.agreedIn.network], [[], NETWORK]);
    assert.match(told.next, /has not asked for a payment here/);
  });

  it("a payment for another request, or none: an error, and nothing sent", async (t) => {
    const { seller, buyer, h, settings } = await agreed(t);
    const other = await agreed(t);
    let request;
    await other.buyer.accept(other.h, { card: (asked) => Promise.reject((request = asked)) }).catch(() => {});
    const credential = await settings.card(request);
    await assert.rejects(buyer.accept(h, { card: async () => credential }), /for none of the seller's requests/);
    await assert.rejects(
      buyer.accept(h, { card: () => Promise.reject(new Error("the owner said no")) }),
      /the owner said no/,
    );
    assert.equal(seller.cards.length, 0);
    isBought(await buyer.accept(h));
  });
});
