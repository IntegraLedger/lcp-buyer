// Buying on a ledger that takes a second payment for the same H. What counts is how many different acts were signed, sent and taken
// for one H: one, whatever goes wrong. Every row runs with a stand-in, and with the real acts and signatures of each ledger that has a
// part here. No ledger is asked for anything.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { knows, lcpBuyer, standing } from "@integraledger/lcp-buyer";
import { LEDGER } from "./ledger.mjs";
import { LEDGERS } from "./ledgers.mjs";
import { LIMIT, asks, cardRequest, is, isBought, lose, meet, say, saysNo, sendings } from "./meet.mjs";
import { NETWORK } from "./seller.mjs";

const ALL = Object.entries(LEDGERS);
const never = () => new Promise(() => {});
const over = { code: "time-over" };

/** The different acts that were sent to the seller. */
const actsIn = (sent) => {
  const shown = sent.filter(({ pays, byCard }) => pays && !byCard);
  return new Set(shown.map(({ headers }) => headers.get("PAYMENT-SIGNATURE") ?? headers.get("authorization"))).size;
};
const throws = (error) => () => Promise.reject(error);

/** What stops a function of the developer's own by its name: `facts`, `act` or `text`. */
const stops = (name, wait) => (what) => (what === name ? wait() : undefined);

describe("a ledger that takes a second payment for the same H", { timeout: LIMIT }, () => {
  for (const [name, ledger, protocol] of ALL.flatMap(([name, one]) => one.protocols.map((by) => [name, one, by]))) {
    const THERE = { sells: "on-ledger", on: [name] };
    const on = `${protocol} on ${name}`;
    const begin = async (t, options) => {
      const all = await meet(t, { seller: THERE, ...options });
      const ask = (by = all.buyer) => by.ask(`${all.seller.url}/${protocol}`);
      return { ...all, ask, first: await ask() };
    };

    it(`${on}: bought, and collected again: one act`, async (t) => {
      const { buyer, seller, asked, sent, first } = await begin(t);
      const { amount, currency, network, agreesOnly } = first.price;
      assert.deepEqual([amount, currency, network, agreesOnly], ["10000", ledger.asset, ledger.network, false]);
      const told = await buyer.accept(first.h);
      isBought(told);
      assert.equal(await told.response.text(), "the report\n");
      isBought(await buyer.accept(first.h));
      isBought(await buyer.continue(first.h));
      assert.deepEqual([asked, actsIn(sent), seller.acts.length], [{ facts: 1, act: 1, text: 0 }, 1, 1]);
      buyer.forget(first.h);
    });

    it(`${on}: refused, and accepted again: the same act, while it can be used`, async (t) => {
      const { buyer, seller, asked, sent, first } = await begin(t, { seller: { ...THERE, funded: false } });
      for (let i = 0; i < 3; i++) is(await buyer.accept(first.h), "payment-not-accepted", "open", "not-taken");
      assert.throws(() => buyer.forget(first.h), { code: "would-forget" });
      seller.funded = true;
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.facts, asked.act, actsIn(sent), seller.acts.length], [1, 1, 1, 1]);
    });

    for (const isEstimated of ledger.ends) {
      const end = isEstimated ? "is over by an estimate" : "is over";
      it(`${on}: refused, and the time of the act ${end}: nothing is sent, and \`next\` says to ask again`, async (t) => {
        let now = Date.now();
        const alter = (own, { seconds }) => ({
          ...own,
          ...(isEstimated && name === "stand-in" && { until: new Date(now + 2000 * seconds) }),
        });
        const all = await begin(t, { seller: { ...THERE, funded: false }, clock: () => now, own: { alter } });
        const { buyer, sent, asked, first, saved, settings, ask } = all;
        const told = await buyer.accept(first.h);
        assert.equal(told.untilIsEstimated, isEstimated ? true : undefined);
        assert.match(told.next, isEstimated ? /until about 20/ : /until 20/);
        const { unfinished, next } = await ask();
        assert.deepEqual(unfinished[0].untilIsEstimated, told.untilIsEstimated);
        assert.match(next, isEstimated ? /Wait until about 20/ : /Wait until 20/);
        now = Date.parse(told.until);
        const before = sent.length;
        for (const by of [buyer, lcpBuyer({ ...settings, records: [saved.at(-1)] })]) {
          const late = await by.accept(first.h);
          is(late, "payment-not-accepted", "ended", "not-taken");
          assert.match(late.next, /signed once\. To buy, ask again/);
          assert.equal(/look at your own account/.test(late.next), isEstimated);
        }
        assert.deepEqual([sent.length, asked.act], [before, 1]);
        // It is no word of the seller's, who is still asked when this purchase is continued.
        await buyer.continue(first.h);
        assert.equal(sent.length, before + 1);
        buyer.forget(first.h);
      });
    }

    it(`${on}: the answer is lost and the time of the act is over: the clock says nothing of the money`, async (t) => {
      let now = Date.now();
      let isLost = true;
      const answers = async ({ pays, go }) => (pays && isLost ? (await go(), lose()) : undefined);
      const { buyer, seller, asked, first } = await begin(t, { clock: () => now, answers });
      const { until } = await buyer.accept(first.h, sendings(1));
      now = Date.parse(until) + 1000;
      is(standing(buyer.record(first.h), { now }), "still-working", undefined, "may-have-moved");
      is(await buyer.accept(first.h, sendings(1)), "still-working", undefined, "may-have-moved");
      isLost = false;
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.act, seller.acts.length], [1, 1]);
    });

    it(`${on}: refused, sent again, and that answer is lost: it stays in doubt when the time of the act is over`, async (t) => {
      let now = Date.now();
      let isLost = false;
      const answers = async ({ pays, go }) => (pays && isLost ? (await go(), lose()) : undefined);
      const { buyer, seller, asked, first } = await begin(t, {
        ...{ seller: { ...THERE, funded: false }, clock: () => now, answers },
      });
      const { until } = await buyer.accept(first.h);
      [seller.funded, isLost] = [true, true];
      is(await buyer.accept(first.h, sendings(1)), "still-working", undefined, "may-have-moved");
      now = Date.parse(until) + 1000;
      is(standing(buyer.record(first.h), { now }), "still-working", undefined, "may-have-moved");
      isLost = false;
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.act, seller.acts.length], [1, 1]);
    });

    it(`${on}: \`facts\` fails, is slow, or gives nonsense: nothing is signed, and the next call asks again`, async (t) => {
      let [before, alter] = [throws(new Error("the node is down")), (own) => own];
      const own = { before: stops("facts", () => before()), alter: (...given) => alter(...given) };
      const { buyer, asked, sent, first, ask } = await begin(t, { own });
      await assert.rejects(buyer.accept(first.h), /the node is down/);
      [before, alter] = [() => {}, () => ledger.nonsense()];
      await assert.rejects(buyer.accept(first.h), ({ code }) => typeof code === "string");
      const late = Promise.withResolvers();
      [before, alter] = [() => late.promise, (own) => own];
      await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }), over);
      late.resolve();
      await ask();
      assert.deepEqual([asked, actsIn(sent), buyer.record(first.h).sent], [{ facts: 3, act: 0, text: 0 }, 0, []]);
      before = () => {};
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.facts, asked.act], [4, 1]);
    });

    it(`${on}: a signer slower than the call is asked once, and what it gives is what is sent`, async (t) => {
      const signed = Promise.withResolvers();
      const before = stops("act", () => signed.promise);
      const { buyer, seller, asked, sent, first, ask } = await begin(t, { own: { before } });
      for (let i = 0; i < 2; i++) await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }), over);
      assert.equal((await ask()).unfinished.length, 0);
      const waiting = buyer.accept(first.h);
      signed.resolve();
      isBought(await waiting);
      assert.deepEqual([asked.facts, asked.act, actsIn(sent), seller.acts.length], [1, 1, 1, 1]);
    });

    it(`${on}: a signer that is slower than its act lives: nothing is paid, that H is used up, and a new agreement is bought`, async (t) => {
      let now = Date.now();
      const signed = Promise.withResolvers();
      const before = stops("act", () => signed.promise);
      const { buyer, seller, asked, sent, first, ask } = await begin(t, { own: { before }, clock: () => now });
      await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }), over);
      now += 3_600_000;
      seller.funded = false;
      signed.resolve();
      for (let i = 0; i < 2; i++) {
        const late = await buyer.accept(first.h);
        is(late, "payment-not-accepted", "ended", "not-taken");
        assert.match(late.next, /signed once\. To buy, ask again/);
      }
      // It went once, for the seller's word on it, and never again.
      assert.deepEqual([asked.act, sent.filter(({ pays }) => pays).length], [1, 1]);
      seller.funded = true;
      seller.clock = () => now;
      const next = await ask();
      assert.notEqual(next.h, first.h);
      isBought(await buyer.accept(next.h));
      assert.deepEqual([asked.act, seller.acts.length], [2, 1]);
    });

    it(`${on}: what it gives while nobody waits is held; and a signer that fails is asked again`, async (t) => {
      let wait = throws(new Error("not now"));
      const { buyer, asked, sent, first, ask } = await begin(t, { own: { before: stops("act", () => wait()) } });
      await assert.rejects(buyer.accept(first.h), /not now/);
      const signed = Promise.withResolvers();
      wait = () => signed.promise;
      await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }), over);
      signed.resolve();
      while (buyer.record(first.h).sent.length === 0) await ask();
      assert.deepEqual([buyer.record(first.h).sent.length, actsIn(sent)], [1, 0]);
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.act, actsIn(sent)], [2, 1]);
    });

    it(`${on}: another price is named while the first is with the signer, or is not sent yet: nothing is sent`, async (t) => {
      for (const how of ["with the signer", "not sent yet"]) {
        const signed = Promise.withResolvers();
        const before = stops("act", () => signed.promise);
        let isFull = how === "not sent yet";
        const save = () => assert.ok(!isFull, "the disk is full");
        const seller = { ...THERE, others: ["900000"] };
        const { buyer, sent, asked, first, ask, ...all } = await begin(t, { seller, save, own: { before } });
        const dear = first.prices.find(({ amount }) => amount === "900000");
        if (isFull) signed.resolve();
        const wait = { total: isFull ? 5 : 0.1 };
        await assert.rejects(buyer.accept(first.h, { pays: dear.id, wait }), isFull ? /the disk is full/ : over);
        isFull = false;
        // Who names none means the first that was shown, which is the cheap one here.
        for (const pays of [first.price.id, undefined]) {
          const told = await buyer.accept(first.h, { pays });
          assert.notEqual(told.outcome, "bought");
          assert.match(
            told.reason,
            new RegExp(`^nothing was sent: .*900000 of ${ledger.asset}.* ${how}.*${dear.id}.*forget`),
          );
        }
        signed.resolve();
        while (buyer.record(first.h).sent.length === 0) await ask();
        await buyer.accept(first.h, { pays: first.price.id });
        assert.deepEqual([asked.act, actsIn(sent), all.seller.acts.length], [1, 0, 0]);
        isBought(await buyer.accept(first.h, { pays: dear.id }));
        assert.deepEqual([asked.act, all.seller.acts.map(({ amount }) => amount)], [1, ["900000"]]);
      }
    });

    it(`${on}: the record of an offer, where its ledger has no setting: an error says what is missing`, async (t) => {
      const { settings, count, asked, first } = await begin(t);
      const { ledgers: _, signer: __, ...bare } = settings;
      for (const buyer of [lcpBuyer({ ...bare, signer: settings.signer }), lcpBuyer(bare)]) {
        const missing = { code: "no-setting", message: new RegExp(`no setting in \`ledgers\` for ${ledger.network}`) };
        await assert.rejects(buyer.accept(first.record), missing);
      }
      const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" } });
      const { record } = await buyer.ask(`${seller.url}/${protocol}`);
      await assert.rejects(lcpBuyer(bare).accept(record), { code: "no-setting", message: /has no `signer`/ });
      assert.deepEqual([count.TransferWithAuthorization, asked.act], [0, 0]);
    });

    it(`${on}: a signer that never answers: \`forget\` ends it, and what it gives after is sent to nobody`, async (t) => {
      const signed = Promise.withResolvers();
      let wait = () => signed.promise;
      const all = await begin(t, {
        seller: { ...THERE, isOneSale: true },
        own: { before: stops("act", () => wait()) },
      });
      const { buyer, seller, sent, first, ask } = all;
      await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }), over);
      buyer.forget(first.h);
      wait = () => {};
      const { h } = await ask();
      assert.equal(h, first.h);
      signed.resolve();
      isBought(await buyer.accept(h));
      assert.deepEqual([actsIn(sent), seller.acts.length], [1, 1]);
    });

    it(`${on}: \`save\` fails or is slow, again and again: one act, and it is sent once it is saved`, async (t) => {
      const plans = [throws(new Error("the disk is full")), never, throws(new Error("the disk is full"))];
      const save = () => plans.shift()?.();
      const { buyer, seller, asked, sent, first } = await begin(t, { save });
      while (plans.length > 0) await assert.rejects(buyer.accept(first.h, { wait: { total: 0.1 } }));
      assert.equal(actsIn(sent), 0);
      isBought(await buyer.accept(first.h));
      assert.deepEqual([asked.act, actsIn(sent), seller.acts.length], [1, 1, 1]);
    });

    it(`${on}: another price of the same agreement, on this ledger or another: not signed, and it says why`, async (t) => {
      for (const from of [ledger.network, NETWORK]) {
        const seller = { ...THERE, on: [name, "evm"], funded: false };
        const { buyer, asked, count, sent, first } = await begin(t, { seller });
        const [one, other] = [ledger.network, NETWORK].map((on) => first.prices.find(({ network }) => network === on));
        const [pays, then] = from === ledger.network ? [one, other] : [other, one];
        is(await buyer.accept(first.h, { pays: pays.id }), "payment-not-accepted", "open", "not-taken");
        const before = sent.length;
        const told = await buyer.accept(first.h, { pays: then.id });
        is(told, "payment-not-accepted", "open", "not-taken");
        assert.match(told.reason, /^nothing was signed: another price of this agreement was signed already/);
        assert.equal(sent.length, before);
        assert.equal(asked.act + count.TransferWithAuthorization, 1);
      }
    });

    it(`${on}: the seller asks for another price now: what was signed is not sent as if it were that one`, async (t) => {
      const seller = { ...THERE, funded: false, isOneSale: true };
      const all = await begin(t, { seller });
      is(await all.buyer.accept(all.first.h), "payment-not-accepted", "open", "not-taken");
      all.seller.units = "20000";
      const again = await all.ask();
      assert.deepEqual([again.h, again.price.amount], [all.first.h, "20000"]);
      const before = all.sent.length;
      assert.match((await all.buyer.accept(again.h)).reason, /^nothing was signed/);
      assert.deepEqual([all.sent.length, all.asked.act], [before, 1]);
    });

    it(`${on}: a record is taken back whole, also where its ledger has no setting, and is continued there`, async (t) => {
      let isLost = true;
      const answers = async ({ pays, go }) => (pays && isLost ? (await go(), lose()) : undefined);
      const { buyer, seller, saved, settings, asked, sent, first } = await begin(t, { answers });
      await buyer.accept(first.h, sendings(1));
      for (const record of [first.record, ...saved])
        assert.deepEqual(lcpBuyer({ ...settings, records: [record] }).record(first.h), record);
      isLost = false;
      const { ledgers: _, signer: __, ...bare } = settings;
      const other = lcpBuyer({ ...bare, records: [saved.at(-1)] });
      is(await other.ask(`${seller.url}/${protocol}`), "cannot-pay", undefined, "not-moved");
      isBought(await other.continue(first.h));
      assert.deepEqual([asked.act, actsIn(sent), seller.acts.length], [1, 1, 1]);
    });

    it(`${on}: a proof of control is a text that this ledger's setting signs; without one it is said at once`, async (t) => {
      const { buyer, saved, settings, asked, first } = await begin(t, { seller: { ...THERE, asksForProof: true } });
      isBought(await buyer.accept(first.h));
      assert.equal((await buyer.continue(first.h)).goods, "here");
      assert.equal(asked.text, 1);
      const { ledgers: _, ...bare } = settings;
      const told = await lcpBuyer({ ...bare, records: [saved.at(-1)] }).continue(first.h);
      assert.match(told.reason, /no key or setting that proves on that ledger that it paid/);
      assert.equal(told.money, "moved");
    });

    it(`${on}: two processes with one record each of the same offer: the act of the first is the one that is sent`, async (t) => {
      const store = new Map();
      // As the page says: it is compared and written in one step.
      const save = (record) => {
        const kept = store.get(record.h);
        if (kept !== undefined && !knows(record, kept))
          throw new Error("the store holds what this record does not know");
        store.set(record.h, record);
      };
      const answers = ({ pays }) => (pays && !isBack ? say("still-working", 409) : undefined);
      let isBack = false;
      const { buyer, seller, settings, sent, first } = await begin(t, { save, answers });
      // By a clock that is half a minute behind, for an act with nothing of chance in it is the same one within a second.
      const other = lcpBuyer({ ...settings, clock: () => Date.now() - 30_000 });
      await other.accept({ ...first.record }, sendings(1));
      await assert.rejects(buyer.accept(first.h), /the store holds/);
      await assert.rejects(buyer.accept(first.h), /the store holds/);
      assert.equal(actsIn(sent), 1);
      isBack = true;
      isBought(await buyer.accept(store.get(first.h)));
      assert.deepEqual([actsIn(sent), seller.acts.length, buyer.record(first.h).sent.length], [1, 1, 1]);
    });
  }

  it("what was never sent gave way to another process's payment: it holds nothing back any more", async (t) => {
    let isFull = true;
    const save = () => assert.ok(!isFull, "the disk is full");
    const answers = ({ pays }) => (pays && !isFull ? say("still-working", 409) : undefined);
    const seller = { sells: "on-ledger", on: ["stand-in"], others: ["900000"] };
    const { buyer, settings, sent, ...all } = await meet(t, { seller, save, answers });
    const { h, price, prices, record } = await buyer.ask(`${all.seller.url}/x402`);
    const dear = prices.find(({ amount }) => amount === "900000");
    await assert.rejects(buyer.accept(h, { pays: price.id }), /the disk is full/);
    isFull = false;
    const other = lcpBuyer(settings);
    await other.accept(record, { pays: dear.id, ...sendings(1) });
    const told = await buyer.accept(other.record(h), { pays: dear.id, ...sendings(1) });
    is(told, "still-working", undefined, "may-have-moved");
    assert.doesNotMatch(told.reason ?? "", /nothing was sent/);
    assert.deepEqual([actsIn(sent), buyer.record(h).sent.map((one) => one.price.amount)], [1, ["900000"]]);
  });

  it("a signer is slow, and another process has signed since: what it gives late is sent to nobody", async (t) => {
    const signed = Promise.withResolvers();
    let isSlow = true;
    const own = { before: stops("act", () => (isSlow ? signed.promise : undefined)) };
    let isLost = true;
    const answers = ({ pays }) => (pays && isLost ? say("still-working", 409) : undefined);
    const { buyer, settings, sent, ...all } = await meet(t, {
      seller: { sells: "on-ledger", on: ["stand-in"] },
      ...{ own, answers },
    });
    const { h, record } = await buyer.ask(`${all.seller.url}/x402`);
    await assert.rejects(buyer.accept(h, { wait: { total: 0.1 } }), over);
    isSlow = false;
    const other = lcpBuyer(settings);
    await other.accept(record, sendings(1));
    await buyer.accept(other.record(h), sendings(1));
    signed.resolve();
    // Whole questions and answers go by, in which it could have been taken up.
    for (let i = 0; i < 3; i++) await buyer.ask(`${all.seller.url}/x402`);
    assert.equal(buyer.record(h).sent.length, 1);
    isLost = false;
    isBought(await buyer.accept(h));
    assert.deepEqual([actsIn(sent), all.seller.acts.length], [1, 1]);
  });

  it("a ledger's part signs for longer than was shown: an error, and nothing is sent; of an estimate it says about", async (t) => {
    const until = new Date(Date.now() + 3600_000);
    for (const isEstimated of [false, true]) {
      const { seller, buyer, sent } = await meet(t, {
        seller: { sells: "on-ledger", on: ["stand-in"] },
        own: { until, isEstimated },
      });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      if (isEstimated) isBought(await buyer.accept(h));
      else {
        const late = { code: "disagree", message: /for longer than was shown/ };
        await assert.rejects(buyer.accept(h), late);
        assert.deepEqual([actsIn(sent), buyer.record(h).sent], [0, []]);
      }
    }
  });

  it("an entry for an EVM network pays nothing by x402 there: `signer` does, for the ask as for the payment", async (t) => {
    const asked = { facts: 0, act: 0, text: 0 };
    const ledgers = { [NETWORK]: LEDGERS["stand-in"].open({}, asked) };
    const { seller, settings, count } = await meet(t, { seller: { sells: "on-ledger" }, ledgers });
    const { signer: _, ...bare } = settings;
    is(await lcpBuyer(bare).ask(`${seller.url}/x402`), "cannot-pay", undefined, "not-moved");
    const buyer = lcpBuyer(settings);
    isBought(await buyer.accept((await buyer.ask(`${seller.url}/x402`)).h));
    assert.deepEqual([asked.act, count.TransferWithAuthorization], [0, 1]);
  });

  it("a buyer with no `signer` buys on its own ledger, and an EVM price is told as one it cannot pay", async (t) => {
    const THERE = { sells: "on-ledger" };
    for (const protocol of ["x402", "mpp"]) {
      const { seller, settings } = await meet(t, { seller: { ...THERE, on: ["evm", "stand-in"] } });
      const { signer: _, ...bare } = settings;
      const buyer = lcpBuyer(bare);
      const { h, prices } = await buyer.ask(`${seller.url}/${protocol}`);
      assert.deepEqual(
        prices.map(({ network }) => network),
        [LEDGER],
      );
      isBought(await buyer.accept(h));
      const { ledgers: __, ...none } = bare;
      const told = await lcpBuyer(none).ask(`${seller.url}/${protocol}`);
      is(told, "cannot-pay", undefined, "not-moved");
      assert.match(told.reason, /no `signer`, which pays on Ethereum-type networks/);
      assert.match(told.reason, /no setting in `ledgers`/);
    }
  });

  for (const [name, { network, asset }] of ALL.filter(([, one]) => one.protocols.includes("x402") && !one.movesNothing))
    describe(`an agreement alone, which this ledger cannot make for nothing: ${name}`, () => {
      const CARD = { sells: "by-card", on: [name] };

      it("is marked: its amount is told before and after, no price is paid by it, and the card is", async (t) => {
        const { seller, buyer, asked, count, saved } = await meet(t, { seller: CARD });
        const offered = await buyer.ask(`${seller.url}/x402`);
        assert.deepEqual([offered.price.amount, offered.price.agreesOnly], ["1", true]);
        assert.match(offered.next, new RegExp(`makes the agreement alone, and moves 1 of ${asset} with it`));
        const agreed = await buyer.accept(offered.h);
        // This stand-in's x402 answer asks for no card, and an MPP answer does.
        is(agreed, "agreed", "open", "not-moved");
        assert.deepEqual(agreed.agreedFor, { amount: "1", currency: asset });
        assert.match(
          agreed.next,
          new RegExp(`^The agreement itself moved 1 of ${asset}, which is no part of the price\\.`),
        );
        assert.deepEqual(agreed.agreedIn.network, network);
        assert.equal(standing(saved.at(-1)).money, "not-moved");
        assert.deepEqual([asked.act, count.card, seller.acts.length], [1, 0, 1]);
      });

      it("and then the card: what it pays under the agreement is signed as a text of this ledger's", async (t) => {
        const answers = ({ pays, byCard, headers }) =>
          pays && !byCard && headers.has("PAYMENT-SIGNATURE") ? asks(cardRequest()) : undefined;
        const { seller, buyer, asked, sent } = await meet(t, { seller: CARD, answers });
        const { h } = await buyer.ask(`${seller.url}/x402`);
        const { prices } = await buyer.accept(h);
        await buyer.accept(h, { pays: prices[0].id, ...sendings(1) });
        assert.deepEqual([asked.text, sent.filter(({ byCard }) => byCard).length], [1, 1]);
      });

      it("a card is made, the store fails, and an older record is given: that card is sent, and no other is made", async (t) => {
        let isFull = false;
        const save = () => assert.ok(!isFull, "the disk is full");
        const answers = ({ pays, byCard }) =>
          !pays ? undefined : byCard ? say("settled", 200, "the report\n") : asks(cardRequest());
        for (const on of ["evm", name]) {
          const { seller, buyer, count, sent } = await meet(t, { seller: { ...CARD, on: [on] }, answers, save });
          const { h } = await buyer.ask(`${seller.url}/x402`);
          const pays = (await buyer.accept(h)).prices[0].id;
          const older = buyer.record(h);
          isFull = true;
          await assert.rejects(buyer.accept(h, { pays }), /the disk is full/);
          isFull = false;
          // Naming no price pays nothing, also while a card's payment is held.
          assert.match((await buyer.accept(h)).reason, /^nothing was sent: /);
          isBought(await buyer.accept(older, { pays }));
          assert.deepEqual([count.card, sent.filter(({ byCard }) => byCard).length], [1, 1]);
        }
      });

      it("refused: it can still be taken, so it is listed, is not forgotten, and goes again as it is", async (t) => {
        const { seller, buyer, asked, sent } = await meet(t, { seller: { ...CARD, funded: false } });
        const { h } = await buyer.ask(`${seller.url}/x402`);
        const { until, untilIsEstimated, agreedFor } = await buyer.accept(h);
        assert.ok(until);
        assert.equal(agreedFor, undefined);
        assert.throws(() => buyer.forget(h), { code: "would-forget" });
        const { unfinished } = await buyer.ask(`${seller.url}/x402`);
        assert.deepEqual(unfinished, [
          {
            ...{ h, outcome: "payment-not-accepted", money: "not-moved", until },
            ...(untilIsEstimated && { untilIsEstimated }),
          },
        ]);
        seller.funded = true;
        is(await buyer.accept(h), "agreed", "open", "not-moved");
        assert.deepEqual([asked.act, actsIn(sent), seller.acts.length], [1, 1, 1]);
      });

      it("refused, sent again, and the answer is lost: it is not finished, whatever the clock says", async (t) => {
        let now = Date.now();
        let isLost = false;
        const answers = async ({ pays, go }) => (pays && isLost ? (await go(), lose()) : undefined);
        const { seller, buyer, asked } = await meet(t, {
          seller: { ...CARD, funded: false },
          answers,
          clock: () => now,
        });
        const { h } = await buyer.ask(`${seller.url}/x402`);
        const { until } = await buyer.accept(h);
        [seller.funded, isLost] = [true, true];
        is(await buyer.accept(h, sendings(1)), "still-working", undefined, "not-moved");
        now = Date.parse(until);
        is(await buyer.accept(h, sendings(1)), "still-working", undefined, "not-moved");
        isLost = false;
        is(await buyer.accept(h), "agreed", "open", "not-moved");
        assert.deepEqual([asked.act, seller.acts.length], [1, 1]);
      });

      it("marked, and for more than the least: neither an agreement nor a price, and the amount is told", async (t) => {
        const { seller, buyer } = await meet(t, { seller: { ...CARD, least: "5000000" } });
        const told = await buyer.ask(`${seller.url}/x402`);
        is(told, "cannot-pay", undefined, "not-moved");
        assert.match(
          told.reason,
          new RegExp(`called an agreement alone, and asks for more than that moves: 5000000 of ${asset}`),
        );
      });

      it("not marked: it is told as the price that it looks like", async (t) => {
        const { seller, buyer } = await meet(t, { seller: { ...CARD, marks: false } });
        const told = await buyer.ask(`${seller.url}/x402`);
        assert.deepEqual([told.price.amount, told.price.agreesOnly], ["1", false]);
        for (const one of ["agreement-moves", "agreement-first"]) saysNo(told, one);
      });
    });
});
