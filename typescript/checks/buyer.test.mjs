// Every outcome of the table, and every way a purchase can go, against a stand-in seller that is honest. What is signed, what the
// card is asked for and what is charged are counted.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lcpBuyer, standing } from "@integraledger/lcp-buyer";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { decodeChallengeHeader, encodeCredentialHeader } from "@integraledger/lcp/protocols/mpp";
import {
  LIMIT,
  agreed,
  asks,
  cardRequest,
  is,
  isBought,
  lose,
  meet,
  say,
  saysNo,
  sendings,
  sleeping,
} from "./meet.mjs";
import { NETWORK, TOKEN } from "./seller.mjs";

describe("asking", { concurrency: true, timeout: LIMIT }, () => {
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

  it("why not, in words that tell a developer where to look", async (t) => {
    for (const [seller, options, why] of [
      [{ agreement: "changed" }, {}, /\/agreements\/0x[0-9a-f]{64} gave 13 bytes, whose hash is 0x[0-9a-f]{64}$/],
      [{}, { allowHttp: false }, /For a test on your own machine, set `allowHttp`$/],
      [
        {},
        { choose: () => undefined },
        /^10000 of 0x[0-9a-fA-F]{40} on eip155:84532 is left out by this agent's networks, tokens or choose/,
      ],
    ]) {
      const { seller: its, buyer } = await meet(t, { seller: { sells: "on-ledger", ...seller }, ...options });
      assert.match((await buyer.ask(`${its.url}/x402`)).reason, why);
    }
  });

  for (const [what, written, outcome] of [
    ["a number that a double holds, and in its shortest form", "9007199254740992", "agreement-offered"],
    ["a number that is another one once a double holds it", "0.10000000000000001", "agreement-unavailable"],
    ["a zero with a sign", "-0", "agreement-unavailable"],
    ["half of a character", '"\\ud800"', "agreement-unavailable"],
  ]) {
    it(`an offer with ${what}: ${outcome}`, async (t) => {
      const answers = async ({ agreement, go }) => {
        if (agreement) return undefined;
        const offer = Buffer.from((await go()).headers.get("PAYMENT-REQUIRED"), "base64").toString();
        const changed = offer.replace('"extra":{', `"extra":{"note":${written},`);
        assert.notEqual(changed, offer);
        return say(undefined, 402, {}, { "PAYMENT-REQUIRED": Buffer.from(changed).toString("base64") });
      };
      const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, answers });
      const asked = await buyer.ask(`${seller.url}/x402`);
      assert.equal(asked.outcome, outcome);
      if (outcome === "agreement-unavailable") assert.match(asked.reason, /^the seller's offer cannot be read: /);
    });
  }

  it("the same thing again, while a payment for it may have moved money: `next` says so before anything else", async (t) => {
    const answers = ({ pays }) => (pays ? lose() : undefined);
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, answers });
    const first = await buyer.ask(`${seller.url}/x402`);
    assert.match(first.next, /^Read the agreement/);
    is(await buyer.accept(first.h, sendings(1)), "still-working", undefined, "may-have-moved");
    const again = await buyer.ask(`${seller.url}/x402`);
    assert.deepEqual([again.unfinished.map(({ h }) => h), again.money], [[first.h], "not-moved"]);
    assert.match(
      again.next,
      /^You have an unfinished purchase of this same thing[^]*can pay twice\. Read the agreement/,
    );
  });

  for (const protocol of ["x402", "mpp"]) {
    for (const word of ["not-taken", "ended"]) {
      it(`${protocol}, the same thing again after \`${word}\`: what was signed can still be taken, and \`next\` says to wait`, async (t) => {
        let now = Date.now();
        const answers = ({ pays }) => (pays ? say(word) : undefined);
        const { seller, buyer, settings, saved } = await meet(t, {
          seller: { sells: "on-ledger" },
          answers,
          clock: () => now,
        });
        const ask = (by = buyer) => by.ask(`${seller.url}/${protocol}`);
        const [first, second] = [await ask(), await ask()];
        const told = [await buyer.accept(first.h), await buyer.accept(second.h)];
        const both = told.map(({ h, outcome, until }) => ({ h, outcome, money: "not-taken", until }));
        const last = told[1].until > told[0].until ? told[1].until : told[0].until;
        for (const by of [buyer, lcpBuyer({ ...settings, records: [saved.at(-1)] })]) {
          const { unfinished, next } = await ask(by);
          assert.deepEqual(unfinished, by === buyer ? both : both.slice(1));
          assert.match(
            next,
            new RegExp(
              `^A payment [^]*can still be taken[^]*Wait until ${by === buyer ? last : told[1].until}[^]*Read the agreement`,
            ),
          );
          saysNo({ next }, "unfinished");
        }
        now = Date.parse(last);
        const later = await ask();
        assert.deepEqual(later.unfinished, []);
        assert.match(later.next, /^Read the agreement/);
      });
    }

    it(`${protocol}, a seller with one agreement for every sale: \`forget\` drops no payment that can still be taken`, async (t) => {
      let now = Date.now();
      let word = "not-taken";
      const { seller, buyer } = await meet(t, {
        seller: { sells: "on-ledger", isOneSale: true },
        answers: ({ pays }) => (pays ? say(word) : undefined),
        clock: () => now,
      });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      const { until } = await buyer.accept(h);
      const refused = { code: "would-forget", message: new RegExp(until) };
      assert.throws(() => buyer.forget(h), refused);
      assert.equal(buyer.record(h).sent.length, 1);
      word = "still-working";
      await buyer.continue(h, sendings(1));
      assert.throws(() => buyer.forget(h.toUpperCase().replace("0X", "0x")), refused);
      now = Date.parse(until);
      buyer.forget(h);
      assert.equal(buyer.record(h), undefined);
    });
  }

  it("the seller offers no agreement the next time: `next` warns all the same, for an ordinary client may pay now", async (t) => {
    for (const [word, warned] of [
      ["still-working", /^You have an unfinished purchase of this same thing/],
      ["ended", /^A payment that you signed before for this same thing can still be taken/],
    ]) {
      let isPlain = false;
      const headers = { "WWW-Authenticate": 'Payment id="1", realm="r", method="m", intent="charge", request="e30"' };
      const answers = ({ pays }) => (pays ? say(word) : isPlain ? say(undefined, 402, {}, headers) : undefined);
      const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, answers });
      const ask = () => buyer.ask(`${seller.url}/x402`);
      const { h } = await ask();
      isPlain = true;
      const first = await ask();
      is(first, "no-agreement", undefined, "not-moved");
      assert.match(first.next, /^This seller asks for a payment and offers no agreement/);
      await buyer.accept(h, sendings(1));
      const { next } = await ask();
      assert.match(next, warned);
      assert.match(next, /can pay twice\. This seller asks for a payment/);
    }
  });

  it("`forget` drops what was bought, and nothing while its payment is being made", async (t) => {
    const [begun, may] = [Promise.withResolvers(), Promise.withResolvers()];
    const { seller, buyer, settings } = await meet(t, { seller: { sells: "on-ledger" } });
    const slow = {
      ...settings.signer,
      signTypedData: async (typed) => {
        begun.resolve();
        await may.promise;
        return settings.signer.signTypedData(typed);
      },
    };
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const paying = buyer.accept(h, { signer: slow });
    await begun.promise;
    let refused;
    try {
      buyer.forget(h);
    } catch (error) {
      refused = error.code;
    }
    may.resolve();
    isBought(await paying);
    assert.equal(refused, "would-forget");
    buyer.forget(h);
    assert.equal(buyer.record(h), undefined);
  });

  it("an agreement that is not text: `next` says that it cannot be shown", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger", content: Uint8Array.of(0xff, 0xfe) } });
    const asked = await buyer.ask(`${seller.url}/x402`);
    assert.equal(asked.agreement.text, undefined);
    assert.match(asked.next, /^This agreement is not text[^]*ask your owner\. Read/);
  });

  it("a price that the offer does not have: nothing is signed, and the reason says so", async (t) => {
    const { seller, buyer, count } = await meet(t, { seller: { sells: "on-ledger" } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const told = await buyer.accept(h, { pays: "another" });
    is(told, "agreement-offered", "open", "not-moved");
    assert.deepEqual(
      [told.reason, count.TransferWithAuthorization],
      ["nothing was signed: there is no price with the id another", 0],
    );
  });
});

describe("paying on a public ledger", { concurrency: true, timeout: LIMIT }, () => {
  for (const protocol of ["x402", "mpp"]) {
    const onLedger = { sells: "on-ledger" };

    it(`${protocol}: a seller that gives goods again only for a proof is given one, once it asks`, async (t) => {
      const { seller, buyer, count } = await meet(t, { seller: { ...onLedger, asksForProof: true } });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      isBought(await buyer.accept(h));
      isBought(await buyer.continue(h));
      assert.deepEqual([count.TransferWithAuthorization, count.CollectAgain, seller.proofs], [1, 1, 2]);
    });

    it(`${protocol}: bought in one accept, and collected again by the same payment alone`, async (t) => {
      const { seller, buyer, count } = await meet(t, { seller: onLedger });
      const asked = await buyer.ask(`${seller.url}/${protocol}`);
      assert.equal(asked.price.text, "0.01 USDC");
      const bought = await buyer.accept(asked.h);
      isBought(bought);
      assert.equal(await bought.response.text(), "the report\n");
      assert.equal(bought.paidIn.network, NETWORK);
      isBought(await buyer.continue(asked.h));
      assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 0, CollectAgain: 0, card: 0 });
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
      assert.deepEqual([count.TransferWithAuthorization, count.CollectAgain, seller.ledger.size], [1, 0, 1]);
    });

    it(`${protocol}: no funds: the offer stays open, for the same agreement and price`, async (t) => {
      const { seller, buyer } = await meet(t, { seller: { ...onLedger, funded: false } });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
      seller.funded = true;
      const bought = await buyer.accept(h);
      isBought(bought);
      assert.equal(seller.ledger.size, 1);
      // The first signature ended with the second: the token takes an acceptance once.
      assert.equal(bought.until, undefined);
    });
  }

  it("a refused payment is sent again by `continue`: in doubt from then on, and saved so before it is sent", async (t) => {
    let lost = false;
    const { seller, buyer, saved, settings } = await meet(t, {
      seller: { sells: "on-ledger", funded: false },
      answers: ({ pays }) => (lost && pays ? lose() : undefined),
    });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    lost = true;
    is(await buyer.continue(h, sendings(1)), "still-working", undefined, "may-have-moved");
    assert.equal(standing(saved.at(-1)).money, "may-have-moved");
    const full = lcpBuyer({ ...settings, save: () => Promise.reject(new Error("the disk is full")) });
    [lost, seller.funded] = [false, true];
    await assert.rejects(full.continue(saved[1]), /the disk is full/);
    assert.equal(seller.ledger.size, 0);
  });

  it("the goods are not released yet: waited for, and told when they do not come", async (t) => {
    let held = 2;
    const answers = ({ pays }) => (pays && held-- > 0 ? say("settled", 503) : undefined);
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, answers });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const told = await buyer.accept(h);
    assert.deepEqual([told.outcome, told.goods, await told.response.text()], ["bought", "here", "the report\n"]);
    held = 1;
    const later = await buyer.continue(h, sendings(1));
    assert.deepEqual([later.outcome, later.goods], ["bought", "not-ready"]);
    assert.match(later.next, /has not released the goods yet/);
  });

  for (const [protocol, status] of [
    ["x402", 410],
    ["mpp", 409],
  ]) {
    it(`${protocol}: the goods are gone, said by ${status} with no receipt: bought and paid, with the seller's reason, and no more is sent`, async (t) => {
      const [reason, transaction] = ["the goods are no longer kept", `0x${"5".repeat(64)}`];
      const answers = ({ pays }) => (pays ? say("settled", status, { reason, transaction }) : undefined);
      const { seller, buyer, count } = await meet(t, { seller: { sells: "on-ledger" }, answers });
      const { h } = await buyer.ask(`${seller.url}/${protocol}`);
      const told = await buyer.accept(h);
      assert.deepEqual([told.outcome, told.money, told.goods, told.reason], ["bought", "moved", "gone", reason]);
      assert.equal(told.paidIn.transaction, transaction);
      assert.deepEqual(await told.response.json(), { reason, transaction });
      assert.match(told.next, /no goods left to collect here/);
      assert.equal(count.TransferWithAuthorization, 1);
    });
  }

  it("the price has changed since it was shown: nothing is signed", async (t) => {
    const { seller, buyer, count } = await meet(t, { seller: { sells: "on-ledger", funded: false } });
    const { h } = await buyer.ask(`${seller.url}/mpp`);
    seller.units = "20000";
    const refused = await buyer.accept(h);
    is(refused, "payment-not-accepted", "open", "not-taken");
    assert.match(refused.next, /has changed/);
    seller.funded = true;
    const shown = await buyer.accept(h);
    assert.deepEqual([shown.prices[0].amount, count.TransferWithAuthorization], ["20000", 1]);
    assert.match(shown.reason, /^nothing was signed: the price that was shown is asked for no more/);
    isBought(await buyer.accept(h, { pays: shown.prices[0].id }));
  });

  it("a seller that sells either way: on the ledger outright, unless the buyer chooses the agreement", async (t) => {
    const { seller, buyer, settings } = await meet(t, { seller: { sells: "either" } });
    for (const protocol of ["x402", "mpp"]) {
      const asked = await buyer.ask(`${seller.url}/${protocol}`);
      assert.equal(asked.price.text, "0.01 USDC");
      isBought(await buyer.accept(asked.h));
    }
    const choosing = lcpBuyer({ ...settings, choose: (prices) => prices.find(({ agreesOnly }) => agreesOnly) });
    const { h } = await choosing.ask(`${seller.url}/mpp`);
    is(await choosing.accept(h), "agreed", "open", "not-moved");
    const { h: other, prices } = await buyer.ask(`${seller.url}/mpp`);
    const agreement = prices.find(({ agreesOnly }) => agreesOnly);
    is(await buyer.accept(other, { pays: agreement.id }), "agreed", "open", "not-moved");
  });

  for (const sells of ["on-ledger", "by-card"]) {
    for (const how of ["fails after it wrote", "is slower than the call"]) {
      it(`${sells}, \`save\` ${how}: what was signed is held, and accepting again sends that one`, async (t) => {
        const byCard = sells === "by-card";
        const stop = new AbortController();
        const stored = [];
        let isBad = false;
        const save = (record) => {
          stored.push(record);
          if (!isBad) return undefined;
          isBad = false;
          if (how.startsWith("fails")) throw new Error("the disk is full");
          queueMicrotask(() => stop.abort(new Error("the caller stopped")));
          return new Promise(() => {});
        };
        const all = await meet(t, { seller: { sells }, save });
        const { h } = await all.buyer.ask(`${all.seller.url}/mpp`);
        const pays = byCard ? (await all.buyer.accept(h)).prices[0].id : undefined;
        isBad = true;
        const before = all.sent.length;
        await assert.rejects(all.buyer.accept(h, { pays, signal: stop.signal }), /the disk is full|the caller stopped/);
        assert.equal(all.sent.length, before);
        assert.deepEqual(all.buyer.record(h), stored.at(-1));
        const counted = { ...all.count };
        isBought(await all.buyer.accept(h, { pays }));
        assert.deepEqual(all.count, counted);
        const given = lcpBuyer(all.settings);
        isBought(await given.accept(stored.findLast(({ sent }) => sent.at(-1)?.unanswered)));
        assert.equal(all.count.TransferWithAuthorization + all.count.card, byCard ? 2 : 1);
      });
    }
  }

  it("`save` fails: nothing is sent", async (t) => {
    const { seller, buyer } = await meet(t, {
      seller: { sells: "on-ledger" },
      save: async () => assert.fail("the disk is full"),
    });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    await assert.rejects(buyer.accept(h), /the disk is full/);
    assert.equal(seller.ledger.size, 0);
  });

  it("`save` fails, and then another price is named: the first is not sent as if it were that one", async (t) => {
    let isFull = true;
    const save = () => assert.ok(!isFull, "the disk is full");
    const { seller, buyer } = await meet(t, { seller: { sells: "either" }, save });
    const { h, prices } = await buyer.ask(`${seller.url}/mpp`);
    const [price, agreement] = prices;
    await assert.rejects(buyer.accept(h, { pays: price.id }), /the disk is full/);
    isFull = false;
    assert.match((await buyer.accept(h, { pays: agreement.id })).reason, /^nothing was sent: /);
    assert.equal(seller.ledger.size, 0);
    isBought(await buyer.accept(h, { pays: price.id }));
    assert.equal(seller.ledger.size, 1);
  });

  it("a signer that signs with another key than its address: an error, and nothing sent", async (t) => {
    const key = privateKeyToAccount(generatePrivateKey());
    const signer = { address: TOKEN, signTypedData: (typed) => key.signTypedData(typed) };
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, signer });
    const { h } = await buyer.ask(`${seller.url}/mpp`);
    await assert.rejects(buyer.accept(h), /is not said to be "smart"/);
    assert.equal(seller.ledger.size, 0);
  });

  it("an account that is a contract: its signature goes as it signs, whatever its length", async (t) => {
    const signature = `0x${"5a".repeat(640)}`;
    const signer = { type: "smart", address: TOKEN, signTypedData: async () => signature };
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, signer });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    isBought(await buyer.accept(h));
    const [sent] = buyer.record(h).sent;
    const { payload } = JSON.parse(Buffer.from(sent.headers["PAYMENT-SIGNATURE"], "base64").toString());
    assert.deepEqual([payload.signature, payload.authorization.from], [signature, TOKEN.toLowerCase()]);
  });

  it("x402: a seller that sends no LCP-Outcome is read by x402's own answer", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger", words: false, funded: false } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    is(await buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    seller.funded = true;
    isBought(await buyer.accept(h));
  });
});

describe("paying by card", { concurrency: true, timeout: LIMIT }, () => {
  it("the first accept agrees and pays nothing, and the second pays the price it names", async (t) => {
    const { seller, buyer, count, saved } = await meet(t);
    const asked = await buyer.ask(`${seller.url}/mpp`);
    assert.deepEqual([asked.price.amount, asked.price.currency, asked.price.agreesOnly], ["0", TOKEN, true]);
    assert.match(asked.next, /pays nothing yet/);
    const first = await buyer.accept(asked.h);
    is(first, "agreed", "open", "not-moved");
    const [{ id, request, seconds, ...price }] = first.prices;
    assert.ok(seconds > 55 && seconds <= 61, `${seconds}`);
    assert.deepEqual(price, {
      amount: "500",
      currency: "usd",
      to: "stand-in",
      method: "stripe",
      intent: "charge",
      agreesOnly: false,
      header: "Authorization",
    });
    assert.deepEqual(request, { amount: "500", currency: "usd", methodDetails: { networkId: "stand-in" } });
    assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 0, CollectAgain: 0, card: 0 });
    const bought = await buyer.accept(asked.h, { pays: id });
    isBought(bought);
    assert.deepEqual([bought.reference, bought.paidIn, bought.agreedIn], ["charge-1", undefined, first.agreedIn]);
    // The card's request has not ended, and what was taken can not be taken again.
    assert.equal(bought.until, undefined);
    saysNo(bought, "still-usable");
    assert.deepEqual(count, { TransferWithAuthorization: 1, PayUnderAgreement: 1, CollectAgain: 0, card: 1 });
    // Saved when something was signed, and again when the seller has answered.
    const told = saved.map((record) => [record.change, record.sent.at(-1).does, record.sent.at(-1).word]);
    assert.deepEqual(told, [
      [1, "agrees", undefined],
      [2, "agrees", "agreed"],
      [3, "pays-by-card", undefined],
      [4, "pays-by-card", "settled"],
    ]);
  });

  it("the same first accept, made again: it pays nothing, and shows the prices again", async (t) => {
    const { seller, buyer, h, first, count } = await agreed(t);
    const again = await buyer.accept(h);
    is(again, "agreed", "open", "not-moved");
    assert.equal(again.prices[0].id, first.prices[0].id);
    seller.cents = "700";
    assert.equal((await buyer.accept(h)).prices[0].amount, "700");
    assert.deepEqual([count.card, count.TransferWithAuthorization, seller.charges], [0, 1, 0]);
  });

  it("the same second accept, made again: one charge, and the goods", async (t) => {
    const { seller, pay, count } = await agreed(t);
    isBought(await pay());
    const again = await pay();
    isBought(again);
    assert.equal(await again.response.text(), "the report\n");
    assert.deepEqual([count.card, seller.charges], [1, 1]);
  });

  it("the goods are collected again with nothing signed and nothing charged", async (t) => {
    const { seller, buyer, h, pay, count } = await agreed(t);
    isBought(await pay());
    const before = { ...count };
    isBought(await buyer.continue(h));
    assert.deepEqual([count, seller.charges], [before, 1]);
  });

  it("the card is refused: `continue` pays nothing, and the next accept makes another payment", async (t) => {
    const { seller, buyer, h, pay, count } = await agreed(t);
    seller.plan = ["refused"];
    const refused = await pay();
    is(refused, "payment-not-accepted", "open", "not-taken");
    assert.match(refused.next, /The agreement stands, and the payment is still owed/);
    is(await buyer.continue(h), "agreed", "open", "not-taken");
    assert.deepEqual([count.card, seller.cards.length], [1, 1]);
    isBought(await pay());
    assert.deepEqual([count.card, seller.charges], [2, 1]);
  });

  it("another key's signature is refused", async (t) => {
    const { seller, pay } = await agreed(t);
    const signer = privateKeyToAccount(generatePrivateKey());
    is(await pay({ signer }), "payment-not-accepted", "open", "not-taken");
    assert.equal(seller.charges, 0);
    isBought(await pay());
  });

  it("the answer is lost after the charge: the same credential and signature again, and one charge", async (t) => {
    const { seller, pay, count } = await agreed(t);
    seller.plan = ["lost"];
    isBought(await pay());
    assert.equal(seller.cards.length, 2);
    assert.deepEqual(seller.cards[0], seller.cards[1]);
    assert.deepEqual([seller.charges, count.card, count.PayUnderAgreement, count.CollectAgain], [1, 1, 1, 0]);
  });

  it("the answer is lost, and the same thing asked for again: it is listed, and one is charged", async (t) => {
    const { seller, buyer, h, pay, count } = await agreed(t);
    seller.plan = ["lost"];
    const lost = await pay(sendings(1));
    is(lost, "still-working", undefined, "may-have-moved");
    assert.ok(lost.until);
    const { unfinished } = await buyer.ask(`${seller.url}/mpp`);
    assert.deepEqual(unfinished, [{ h, outcome: "still-working", money: "may-have-moved", until: lost.until }]);
    isBought(await buyer.continue(h));
    assert.deepEqual([seller.charges, count.card], [1, 1]);
  });

  it("a seller that says `ended` of a sale its card has settled: the money may have moved", async (t) => {
    const { seller, buyer, h, pay, count } = await agreed(t);
    seller.plan = ["lost", "says-ended", "says-ended"];
    is(await pay(), "stopped", undefined, "may-have-moved");
    is(await pay(), "stopped", undefined, "may-have-moved");
    assert.equal(count.card, 1);
    isBought(await buyer.continue(h));
    assert.equal(seller.charges, 1);
  });

  it("the offer is over before the card is sent: nothing more can be signed", async (t) => {
    const { seller, h, pay, count } = await agreed(t);
    seller.sales.get(h).state = "ended";
    is(await pay(), "payment-not-accepted", "ended", "not-taken");
    const again = await pay();
    is(again, "payment-not-accepted", "ended", "not-taken");
    assert.equal(again.reason, "the sale has ended");
    assert.equal(count.card, 1);
  });

  it("the price has changed: it is shown, and paid only when it is named", async (t) => {
    const { seller, buyer, h, pay, count } = await agreed(t);
    seller.plan = ["refused"];
    await pay();
    seller.cents = "700";
    const changed = await pay();
    is(changed, "agreed", "open", "not-taken");
    assert.deepEqual([changed.prices[0].amount, count.card], ["700", 1]);
    is(await pay(), "agreed", "open", "not-taken");
    isBought(await buyer.accept(h, { pays: changed.prices[0].id }));
    assert.equal(count.card, 2);
  });

  it("the seller's request is over: it is asked for again, and the same price is paid in the same call", async (t) => {
    let ahead = 0;
    const { seller, pay, count } = await agreed(t, { clock: () => Date.now() + ahead });
    ahead = 120_000;
    seller.cents = "700";
    is(await pay(), "agreed", "open", "not-moved");
    assert.equal(count.card, 0);
    seller.cents = "500";
    isBought(await pay());
  });

  it("an agent agrees and leaves, and another process pays what was shown", async (t) => {
    const { seller, buyer, h, pays, settings, count } = await agreed(t);
    const { unfinished } = await buyer.ask(`${seller.url}/mpp`);
    assert.deepEqual(unfinished, [{ h, outcome: "agreed", money: "not-moved" }]);
    const record = JSON.parse(JSON.stringify(buyer.record(h)));
    isBought(await lcpBuyer(settings).accept(record, { pays }));
    assert.equal(count.TransferWithAuthorization, 1);
  });

  it("an amount that is no whole number in its one form is no price: `0500` is none, as on a ledger", async (t) => {
    const answers = ({ pays }) => (pays ? asks(cardRequest({ amount: "0500" }), cardRequest()) : undefined);
    const { seller, buyer } = await meet(t, { answers });
    const { h } = await buyer.ask(`${seller.url}/mpp`);
    const { prices } = await buyer.accept(h);
    assert.deepEqual(
      prices.map(({ amount }) => amount),
      ["500"],
    );
  });

  it("from the record saved before the agreement was sent: the prices are shown first", async (t) => {
    const { seller, saved, settings, h, pays } = await agreed(t);
    const later = lcpBuyer(settings);
    is(await later.accept(saved[0]), "agreed", "open", "not-moved");
    assert.equal(seller.cards.length, 0);
    isBought(await later.accept(h, { pays }));
  });

  it("the program ends after the card was sent: continued from its record, with nothing signed again", async (t) => {
    const { seller, buyer, h, pay, saved, settings } = await agreed(t);
    seller.plan = ["lost"];
    is(await pay(sendings(1)), "still-working", undefined, "may-have-moved");
    const never = () => assert.fail("nothing is to be signed or paid again");
    const nothing = { ...settings, card: never, signer: { address: settings.signer.address, signTypedData: never } };
    const later = lcpBuyer(nothing);
    await assert.rejects(later.continue({ ...saved[0], sent: [] }), /nothing has been signed/);
    // The newest record is the one in which the card's payment has had no answer.
    assert.equal(standing(saved.at(-1)).outcome, "still-working");
    seller.plan = ["says-ended"];
    is(await later.continue(saved.at(-1)), "stopped", undefined, "may-have-moved");
    is(standing(saved.at(-1)), "stopped", undefined, "may-have-moved");
    isBought(await later.continue(h));
    assert.equal(seller.charges, 1);
    // The first process has an older memory, and is given the newest record.
    isBought(await buyer.accept(saved.at(-1)));
    assert.equal(seller.charges, 1);
  });

  it("a seller that asks for another card in its answer to the first", async (t) => {
    const { seller, pay, count } = await agreed(t);
    seller.plan = ["owed", "refused"];
    is(await pay(), "agreed", "open", "not-taken");
    is(await pay(), "payment-not-accepted", "open", "not-taken");
    isBought(await pay());
    assert.deepEqual([count.card, seller.cards.length, seller.charges], [3, 3, 1]);
  });

  it("the agreement alone, while the card is being charged: only the seller knows", async (t) => {
    const { seller, buyer, h, pay, saved, settings, count } = await agreed(t);
    seller.plan = ["slow", "slow", "slow"];
    is(await pay(sendings(1)), "still-working", undefined, "may-have-moved");
    const other = lcpBuyer(settings);
    is(await other.accept(saved[0], sendings(1)), "still-working", undefined, "may-have-moved");
    const nap = sleeping();
    const waiting = lcpBuyer(settings).accept(saved[0], nap.options);
    await nap.asleep;
    seller.plan = [];
    isBought(await buyer.continue(h));
    nap.wake();
    is(await waiting, "stopped", undefined, "may-have-moved");
    is(await other.accept(h), "stopped", undefined, "may-have-moved");
    assert.deepEqual([count.card, seller.charges], [1, 1]);
  });

  it("a seller that asks for no signature", async (t) => {
    const { pay } = await agreed(t, { seller: { wants: false } });
    isBought(await pay());
  });

  it("no `card`: the prices, and what is missing", async (t) => {
    const { buyer, h, pays, first, settings } = await agreed(t, { card: undefined });
    assert.equal(first.prices.length, 1);
    assert.match(first.next, /`card` is not set/);
    is(await buyer.accept(h, { pays }), "agreed", "open", "not-moved");
    const { card } = await meet(t).then(({ settings: own }) => own);
    assert.equal(settings.card, undefined);
    isBought(await buyer.accept(h, { pays, card }));
  });

  it("an agreement by x402, whose seller asks for nothing here", async (t) => {
    const { seller, buyer } = await meet(t);
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const told = await buyer.accept(h);
    is(told, "agreed", "open", "not-moved");
    assert.deepEqual([told.prices, told.agreedIn.network], [[], NETWORK]);
    assert.match(told.next, /asks for no payment that can be read here/);
  });

  it("a signer that gives an empty signature for the card's payment: an error, and nothing sent", async (t) => {
    // A seller may take a card's payment without a look at the header that puts it under the agreement.
    const answers = ({ byCard }) => (byCard ? say("settled", 200, "the report") : undefined);
    const { pay, sent, settings } = await agreed(t, { answers });
    const before = sent.length;
    for (const type of [undefined, "smart"]) {
      const signer = { address: settings.signer.address, type, signTypedData: async () => "0x" };
      await assert.rejects(pay({ signer }), { code: "bad-form" });
    }
    assert.equal(sent.length, before);
    isBought(await pay());
  });

  it("`card` gives a payment for another request, or none: an error, and nothing sent", async (t) => {
    const { seller, pay, settings } = await agreed(t);
    const other = await agreed(t);
    let request;
    await other.pay({ card: (asked) => Promise.reject((request = asked)) }).catch(() => {});
    const credential = await settings.card(request);
    await assert.rejects(pay({ card: async () => credential }), /not for the price that was accepted/);
    await assert.rejects(pay({ card: () => Promise.reject(new Error("the owner said no")) }), /the owner said no/);
    assert.equal(seller.cards.length, 0);
    isBought(await pay());
  });

  it("`card` is given the one price that was named, the agreement, and the seller's address", async (t) => {
    const { seller, h, pay, settings } = await agreed(t);
    let given;
    await pay({ card: (...all) => settings.card(...(given = all)) });
    const [asked, purchase] = given;
    assert.equal(asked.url, `${seller.url}/mpp`);
    assert.deepEqual([purchase.h, purchase.price.amount], [h, "500"]);
    assert.match(purchase.agreement.text, /One report/);
  });
});

describe("what throws carries a word, as its `code`", { concurrency: true, timeout: LIMIT }, () => {
  const onLedger = { sells: "on-ledger" };
  /** A buyer that has asked, and the seller's offer as a record. */
  const asked = async (t, options) => {
    const all = await meet(t, { seller: onLedger, ...options });
    return { ...all, ...(await all.buyer.ask(`${all.seller.url}/x402`)) };
  };

  it("`no-purchase`: there is none with that H, or nothing is signed for it", async (t) => {
    const { buyer, h } = await asked(t);
    await assert.rejects(buyer.accept(`0x${"0".repeat(64)}`), { code: "no-purchase" });
    await assert.rejects(buyer.continue(h), { code: "no-purchase" });
  });

  it("`wrong-version`, `wrong-type`, `bad-form` and `disagree`: a record that this version cannot go by", async (t) => {
    const { settings, record } = await asked(t);
    const bytes = Buffer.from("Another text").toString("base64");
    for (const [kept, code] of [
      [{ ...record, version: 1 }, "wrong-version"],
      [42, "wrong-type"],
      [null, "wrong-type"],
      [{ ...record, protocol: "another" }, "bad-form"],
      [{ ...record, agreement: { ...record.agreement, bytes } }, "disagree"],
    ]) {
      await assert.rejects(lcpBuyer(settings).accept(kept), { code }, code);
      assert.throws(() => lcpBuyer({ ...settings, records: [kept] }), { code }, code);
    }
  });

  it("`wrong-signer`, `wrong-type` and `bad-form`: what a signer gives, on a ledger and by card", async (t) => {
    const { buyer, h } = await asked(t);
    const by = (gives) => ({ address: TOKEN, signTypedData: async () => gives });
    const key = privateKeyToAccount(generatePrivateKey());
    const other = { address: TOKEN, signTypedData: (typed) => key.signTypedData(typed) };
    await assert.rejects(buyer.accept(h, { signer: other }), { code: "wrong-signer" });
    const { pay } = await agreed(t);
    for (const [gives, code] of [
      [undefined, "wrong-type"],
      ["0x", "bad-form"],
      ["0xzz", "bad-form"],
      ["5a", "bad-form"],
      ["0x5", "bad-form"],
    ]) {
      await assert.rejects(buyer.accept(h, { signer: by(gives) }), { code }, `${gives}`);
      await assert.rejects(pay({ signer: by(gives) }), { code }, `${gives}`);
    }
  });

  it("`disagree`: a payment that `card` gave for another request", async (t) => {
    const { pay } = await agreed(t);
    const card = async () => encodeCredentialHeader({ challenge: decodeChallengeHeader(cardRequest()), payload: {} });
    await assert.rejects(pay({ card }), { code: "disagree" });
  });

  it("`time-over` and `too-many-redirects`; and what others throw comes as it was thrown", async (t) => {
    const { settings, h, record } = await asked(t);
    const never = { address: TOKEN, signTypedData: () => new Promise(() => {}) };
    await assert.rejects(lcpBuyer({ ...settings, signer: never, wait: { total: 0.05 } }).accept(record), {
      code: "time-over",
    });
    const round = async () => say(undefined, 302, "", { location: "/again" });
    await assert.rejects(lcpBuyer({ ...settings, fetch: round }).ask("http://seller.example"), {
      code: "too-many-redirects",
    });
    const own = Object.assign(new Error("the disk is full"), { code: "ENOSPC" });
    const full = lcpBuyer({ ...settings, records: [record], save: () => Promise.reject(own) });
    await assert.rejects(full.accept(h), (error) => error === own);
  });
});
