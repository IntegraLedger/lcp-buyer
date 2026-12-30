// The one function that says how a purchase stands, over every record that a purchase can come to. The records are made by the
// functions that make them in a purchase, so that what a crash or a lost answer leaves behind is there too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TABLE, knows, standing } from "@integraledger/lcp-buyer";
import { answeredNow, sentAgain, signedNow } from "../dist/record.js";
import { fateOf, toSendAgain } from "../dist/standing.js";
import { recordIn } from "../dist/reading.js";
import { LIMIT, meet } from "./meet.mjs";
import { TOKEN } from "./seller.mjs";

const WORDS = Object.keys(TABLE.payment);
const NOW = Date.parse("2026-12-23T00:00:00Z");
const price = (id, more = {}) => ({
  id,
  amount: "1",
  currency: "0xa",
  network: "eip155:1",
  intent: "charge",
  agreesOnly: false,
  header: "Authorization",
  request: {},
  ...more,
});
const LEDGER = price("ledger");
const AGREEMENT = price("agreement", { agreesOnly: true });
const CARD = price("card", { currency: "usd", network: undefined });
const ASKED = { asks: { challenges: "" }, prices: [CARD] };
const start = {
  version: 2,
  change: 0,
  protocol: "mpp",
  h: "0x",
  asked: { method: "GET", url: "", body: null },
  request: { method: "GET", url: "", headers: [], body: null },
  agreement: { url: "", bytes: "" },
  offer: {},
  price: "ledger",
  prices: [LEDGER, AGREEMENT],
  sent: [],
};
const sign = (record, does, by) =>
  signedNow(record, { does, price: by, headers: {}, signer: "0xb", until: "2026-12-23T00:01:00.000Z" });
const known = new WeakMap();
const at = (record) => known.get(record) ?? known.set(record, standing(record, { now: NOW })).get(record);

/** Every record that comes next, with what was done: what this package does, and all that a seller can say to it. */
function next(record) {
  const { offer, outcome } = at(record);
  const to = [];
  if (offer === "open" && record.sent.length < 3) {
    if (record.asks === undefined) to.push(sign(record, "pays", LEDGER), sign(record, "agrees", AGREEMENT));
    else to.push(sign(record, "pays-by-card", CARD));
  }
  if (record.sent.length === 0) return to;
  const last = record.sent.length - 1;
  // An answer is to the last sending. When there has been one, what is sent now is what `continue` would send.
  const waiting = record.sent[last].unanswered ? last : -1;
  const again = toSendAgain(record);
  assert.ok(again >= 0, outcome);
  for (const [one, i] of [...(waiting < 0 ? [] : [[record, waiting]]), [sentAgain(record, again), again]]) {
    if (one !== record) to.push(one);
    for (const word of WORDS) {
      const agrees = word === "agreed" && one.sent[i].does !== "pays";
      const { asks, prices } = agrees ? ASKED : {};
      to.push(answeredNow(one, i, { word, asks }, prices));
    }
  }
  return to;
}

const keyOf = ({ change, ...record }) =>
  JSON.stringify([record.sent.map(({ headers, price, ...one }) => one), record.said, record.asks !== undefined]);

function everyRecord() {
  const found = new Map([[keyOf(start), start]]);
  const steps = [];
  const open = [start];
  for (let record = open.pop(); record !== undefined; record = open.pop()) {
    for (const after of next(record)) {
      const key = keyOf(after);
      if (!found.has(key)) {
        found.set(key, after);
        open.push(after);
      }
      // One record for all that say the same, so that each is judged once.
      steps.push([record, found.get(key), after.change]);
    }
  }
  return { records: [...found.values()], steps };
}

describe("how a purchase stands", () => {
  const { records, steps } = everyRecord();
  const payments = ({ sent }) => sent.filter((one) => fateOf(one) !== undefined);
  const holds = (what, rule) =>
    it(what, () => {
      const broken = records.find((record) => !rule(record, at(record)));
      if (broken !== undefined) assert.fail(JSON.stringify([broken.sent, broken.said, at(broken)]));
    });

  it("there are many such records, with up to three things signed", () => {
    assert.ok(records.length > 1000, `${records.length}`);
    assert.ok(records.some(({ sent }) => sent.length === 3));
    const seen = new Set(records.map((record) => at(record).outcome));
    assert.deepEqual([...seen].sort(), [
      "agreed",
      "agreement-offered",
      "bought",
      "payment-not-accepted",
      "seller-declined",
      "still-working",
      "stopped",
    ]);
  });

  holds("`not-moved` exactly when nothing that moves money was sent", (record, { money }) => {
    return (money === "not-moved") === (payments(record).length === 0);
  });
  holds("`not-taken` only when the seller has refused all that was sent", (record, { money }) => {
    return money !== "not-taken" || payments(record).every((one) => fateOf(one) === "refused");
  });
  holds("a card that was once in hand is refused by `not-taken` alone", ({ sent }) =>
    sent.every(
      (one) => one.does !== "pays-by-card" || !one.inHand || fateOf(one) !== "refused" || one.word === "not-taken",
    ),
  );
  holds("nothing more can be signed while a payment is in doubt, or was taken", (record, { offer }) => {
    return offer !== "open" || payments(record).every((one) => fateOf(one) === "refused");
  });
  holds(
    "an agreement that is said to be settled, and a payment under it was asked for or in hand: the money moved",
    (record, { money }) => {
      const { sent, said, asks } = record;
      const paid = sent.some((one) => one.word === "settled" && one.does === "agrees");
      const owed = asks !== undefined || sent.some(({ elsewhere }) => elsewhere !== undefined);
      return said?.word !== "settled" || !paid || !owed || money === "moved";
    },
  );
  it("`settled`, said of an agreement whose answer was lost, or said to wait: the money moved. Said at once, it is as it was", () => {
    const agrees = sign(start, "agrees", AGREEMENT);
    const again = (record) => answeredNow(sentAgain(record, 0), 0, { word: "settled" });
    const atOnce = answeredNow(agrees, 0, { word: "settled" });
    const waited = again(answeredNow(agrees, 0, { word: "still-working" }));
    assert.deepEqual(
      [again(agrees), waited, atOnce, again(atOnce)].map((one) => at(one).money),
      ["moved", "moved", "not-moved", "not-moved"],
    );
  });
  holds("a payment whose last sending had no answer is in doubt, unless it was taken before", ({ sent }) =>
    sent.every((one) => one.does === "agrees" || !one.unanswered || fateOf(one) !== "refused"),
  );
  holds("a refused card is never what is sent again", (record) => {
    const one = record.sent[toSendAgain(record)];
    return one === undefined || one.does !== "pays-by-card" || fateOf(one) !== "refused";
  });
  holds(
    "`next` says that the money may have moved, or until when it still can",
    ({ sent }, { money, until, next, outcome }) => {
      const usable = sent.some((one) => one.does === "pays" && fateOf(one) === "refused") && outcome !== "bought";
      return (
        next.length > 0 &&
        !/undefined|[{}]/.test(next) &&
        next.includes("money may have moved") === (money === "may-have-moved") &&
        (!usable || until !== undefined) &&
        (money === "may-have-moved" || next.includes("can still be used until") === (until !== undefined))
      );
    },
  );

  it("`moved` and `bought` are never taken back", () => {
    for (const [before, after] of steps) {
      if (at(before).money === "moved") assert.equal(at(after).money, "moved");
      if (at(before).outcome === "bought") assert.equal(at(after).outcome, "bought");
    }
  });

  it("whatever was in doubt, `not-taken` opens the sale again", () => {
    for (const record of records) {
      const { money, outcome } = at(record);
      if (money !== "may-have-moved" || outcome === "bought") continue;
      const after = answeredNow(record, toSendAgain(record), { word: "not-taken" });
      assert.equal(at(after).offer, "open", JSON.stringify([record.sent, record.said]));
      // And the seller's next word on the agreement alone, that the payment is owed, does not put it in doubt again.
      const alone = after.sent.findLastIndex(({ does }) => does === "agrees");
      if (alone >= 0) assert.equal(at(answeredNow(after, alone, { word: "agreed" })).offer, "open");
    }
  });

  it("each change has a number one higher", () => {
    for (const [before, , change] of steps) assert.ok(change > before.change);
  });

  it("a signature that has ended can no longer be used", () => {
    const refused = answeredNow(sign(start, "pays", LEDGER), 0, { word: "not-taken" });
    assert.match(at(refused).next, /can still be used until 2026-12-23T00:01:00.000Z/);
    assert.equal(standing(refused, { now: NOW + 60_000 }).until, undefined);
  });

  it("nothing is shown as usable for longer than it was shown before", () => {
    const shown = { ...start, prices: [{ ...LEDGER, seconds: 60 }] };
    const after = answeredNow(sign(shown, "pays", LEDGER), 0, { word: "not-taken" }, [{ ...LEDGER, seconds: 1e9 }]);
    assert.equal(after.prices[0].seconds, 60);
  });

  it("a developer's own words", () => {
    assert.match(standing(start, { now: NOW, words: { "agreement-offered": "Ask Ada." } }).next, /^Ask Ada\./);
  });
});

describe("a record that comes from elsewhere", { concurrency: true, timeout: LIMIT }, () => {
  /** Records as a purchase leaves them: offered, refused, bought; agreed and its card asked for, and paid by it. */
  const real = async (t) => {
    const found = [];
    for (const [sells, protocol] of [
      ["on-ledger", "x402"],
      ["either", "mpp"],
      ["by-card", "mpp"],
    ]) {
      const { seller, buyer } = await meet(t, { seller: { sells, funded: sells !== "on-ledger" } });
      const { h, record } = await buyer.ask(`${seller.url}/${protocol}`, { method: "POST", body: "one" });
      const { prices } = await buyer.accept(h);
      found.push(record, buyer.record(h));
      seller.funded = true;
      await buyer.accept(h, { pays: prices?.[0]?.id });
      found.push(buyer.record(h));
    }
    return found;
  };
  const JUNK = [null, true, -1, 1.5, 1e300, "", "constructor", "0x", [], [null], {}, { toString: 0 }];
  /** The value with junk in each of its places, one after the other, and with each of its members left out. */
  function* spoiled(value) {
    yield* JUNK;
    if (typeof value !== "object" || value === null) return;
    for (const name of Object.keys(value)) {
      const { [name]: _, ...rest } = value;
      yield Array.isArray(value) ? value.toSpliced(Number(name), 1) : rest;
      for (const other of spoiled(value[name])) {
        yield Array.isArray(value) ? value.with(Number(name), other) : { ...value, [name]: other };
      }
    }
  }

  it("is taken where it is whole, and with junk in any place of it is refused by a word, or is still one to go by", async (t) => {
    let [taken, refused] = [0, 0];
    for (const record of await real(t)) {
      assert.deepEqual(recordIn(record), record);
      for (const made of spoiled(record)) {
        let kept;
        try {
          kept = recordIn(made);
        } catch (error) {
          assert.equal(typeof error.code, "string", `${error} for ${JSON.stringify(made).slice(0, 200)}`);
          refused++;
          continue;
        }
        taken++;
        standing(kept, { now: NOW });
        toSendAgain(kept);
        assert.ok(knows(kept, kept));
      }
    }
    assert.ok(taken > 1000 && refused > 5000, `${taken} taken, ${refused} refused`);
  });

  it("whose price is not the one that its own offer asks: refused, and nothing is signed", async (t) => {
    for (const record of await real(t)) {
      for (const change of [
        { amount: "1" },
        { to: TOKEN },
        { currency: "eur" },
        { network: "eip155:1" },
        { id: "another" },
      ]) {
        const prices = [{ ...record.prices[0], ...change }];
        assert.throws(() => recordIn({ ...record, prices }), { code: "disagree" }, JSON.stringify(change));
      }
      if (record.asks !== undefined) continue;
      const longer = [{ ...record.prices[0], seconds: 1e9 }];
      assert.throws(() => recordIn({ ...record, prices: longer }), { code: "disagree" });
    }
  });

  it("whose price has a note of the developer's, or other words: the seller's own price stands in its place", async (t) => {
    for (const record of await real(t)) {
      const prices = record.prices.map((price) => ({ ...price, note: "mine", text: "0.000001 USDC" }));
      assert.deepEqual(recordIn({ ...record, prices }), record);
    }
  });

  it("says which place of it is wrong: what is absent or of another type, and what is not in its form", async (t) => {
    const [, record] = await real(t);
    const [sent] = record.sent;
    for (const [change, code, place] of [
      [{ change: "1" }, "wrong-type", /`change`/],
      [{ change: 1.5 }, "bad-form", /`change`/],
      [{ sent: [{ ...sent, does: "gives" }] }, "bad-form", /`sent\[0\]\.does`/],
      [{ sent: [{ ...sent, signer: undefined }] }, "wrong-type", /`sent\[0\]\.signer`/],
      [{ said: { word: "a later word" } }, "bad-form", /`said\.word`/],
      [{ request: { ...record.request, headers: [["a"]] } }, "wrong-type", /`request\.headers\[0\]/],
      [{ request: { ...record.request, url: "nowhere" } }, "bad-form", /`request\.url`/],
      [{ request: { ...record.request, body: "*" } }, "bad-form", /`request\.body`/],
      [{ offer: {} }, "bad-form", /`offer`/],
    ]) {
      assert.throws(() => recordIn({ ...record, ...change }), { code, message: place }, JSON.stringify(change));
    }
  });
});
