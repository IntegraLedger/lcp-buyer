// What is Algorand's own: who pays the ledger's fee and how much, an account that lets another's key sign, a salted key, and rounds.
// What holds for every ledger that signs once is in ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { algorand } from "@integraledger/lcp-buyer/algorand";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, is, isBought, meet, sendings } from "./meet.mjs";

const { network, payTo, asset, extra } = LEDGERS.algorand;
const ON = { sells: "on-ledger", on: ["algorand"] };
const H = new Uint8Array(32).fill(7);
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const REQUEST = { scheme: "exact", network, asset, amount: "10000", payTo, maxTimeoutSeconds: 60, extra };
const make = async (own = {}, change = {}, seconds = 60) => {
  const { address, x402 } = LEDGERS.algorand.open(own, none())(network);
  const requirement = { ...REQUEST, ...change };
  assert.equal(whyNot(x402, requirement, H), undefined);
  const made = await (await x402.prepare(requirement, H, { now: NOW, seconds, signal }))();
  return { ...made, address, read: await LEDGERS.algorand.read(made.payload) };
};

describe("Algorand", { timeout: LIMIT }, () => {
  it("each kind of account pays; those of an ordinary key prove by a text that they hold it", async (t) => {
    for (const account of LEDGERS.algorand.accounts) {
      const asksForProof = account !== "salted";
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof }, own: { account } });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here", account);
      assert.equal(seller.proofs, asksForProof ? 2 : 0);
      assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address);
    }
  });

  it("a salted key proves nothing by a text: it is said, and what was bought stays bought", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { account: "salted" } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    isBought(await buyer.accept(h));
    const { signal, wait } = sendings(1);
    const told = await buyer.continue(h, { signal, wait });
    assert.deepEqual([told.outcome, told.money, told.goods], ["bought", "moved", "not-given"]);
    assert.match(told.reason, /no key or setting that proves on that ledger/);
    assert.equal(signal.aborted, false);
  });

  it("a salted key is offered no agreement alone, for what is paid under one needs a text: neither by `ask` nor from a record", async (t) => {
    const CARD = { sells: "by-card", on: ["algorand"] };
    const { seller, buyer, asked, settings } = await meet(t, { seller: CARD, own: { account: "salted" } });
    const told = await buyer.ask(`${seller.url}/x402`);
    is(told, "cannot-pay", undefined, "not-moved");
    assert.match(told.reason, /can prove nothing by a signed text, so nothing could be paid under the agreement/);
    // Another process, whose key signs texts, was offered it.
    const other = await meet(t, { seller: CARD });
    const { record } = await other.buyer.ask(`${other.seller.url}/x402`);
    await assert.rejects(buyer.accept(record), { code: "no-setting", message: /can prove nothing/ });
    assert.deepEqual([asked.act, settings.ledgers[network](network).prover], [0, undefined]);
  });

  it("an act is one transfer of the price, whose fee another pays: for both transactions, and more for a salted key", async () => {
    for (const [account, fee] of [
      ["key", 2000n],
      ["rekeyed", 2000n],
      ["salted", 4000n],
    ]) {
      const { address, read } = await make({ account });
      const { from, to, asset: moved, amount, fee: own, feePayer } = read.act;
      assert.deepEqual([from, to, moved, amount, own], [address, payTo, asset, 10_000n, 0n]);
      assert.deepEqual([feePayer.address, feePayer.fee], [extra.feePayer, fee], account);
    }
  });

  it("where the offer names nobody who pays the fee, the buyer pays its own", async () => {
    for (const [account, fee] of [
      ["key", 1000n],
      ["salted", 3000n],
    ]) {
      const { read } = await make({ account }, { extra: {} });
      assert.deepEqual([read.act.fee, read.act.feePayer], [fee, undefined]);
    }
  });

  it("its last round is as many away as the price lives, at three seconds each, and never more than a thousand", async () => {
    for (const [seconds, rounds, ends] of [
      [60, 20, "2026-12-30T12:02:00.500Z"],
      [2, 1, "2026-12-30T12:00:04.500Z"],
      [3000, 1000, "2026-12-30T13:40:00.500Z"],
      [86_400, 1000, "2027-01-01T12:00:00.500Z"],
    ]) {
      const { read, until, untilIsEstimated } = await make({}, {}, seconds);
      const { firstRound, lastRound } = read.act;
      assert.deepEqual([firstRound, lastRound], [70_702_440, 70_702_440 + rounds]);
      assert.deepEqual([until.toISOString(), untilIsEstimated], [ends, true]);
    }
  });

  it("what is refused before anything is signed", () => {
    const { address, x402 } = LEDGERS.algorand.open({}, none())(network);
    for (const [change, why] of [
      [{ payTo: address }, /pays this buyer's own account/],
      [{ payTo: "0.0.5" }, /not one of Algorand/],
      [{ asset: "0" }, /not named by its number/],
      [{ asset: "ALGO" }, /not named by its number/],
      [{ amount: "0" }, /cannot move nothing/],
      [{ amount: "0.5" }, /not a whole number/],
      [{ extra: { feePayer: address } }, /paid by this buyer's own account/],
      [{ extra: { feePayer: "somebody" } }, /who pays the ledger's fee/],
      [{ scheme: "upto" }, /scheme/],
    ]) {
      assert.match(whyNot(x402, { ...REQUEST, ...change }, H) ?? "", why, JSON.stringify(change));
    }
    assert.equal(whyNot(x402, REQUEST, H), undefined);
  });

  it("signed by another key: an error, and nothing is sent; and an account is one, on a network that is known", async (t) => {
    const by = { sign: () => new Uint8Array(64).fill(1) };
    const { seller, buyer, sent, settings } = await meet(t, { seller: ON, own: { by } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    await assert.rejects(buyer.accept(h), { code: "wrong-signer" });
    assert.deepEqual([sent.filter(({ pays }) => pays).length, buyer.record(h).sent.length], [0, 0]);
    await assert.rejects(settings.ledgers[network](network).prover.signText("a text"), { code: "wrong-signer" });
    assert.throws(() => algorand({ address: "0.0.5" }), { code: "bad-form" });
    assert.throws(() => algorand({ address: payTo, signedBy: "0.0.5" }), { code: "bad-form" });
    const elsewhere = `algorand:${"A".repeat(32)}`;
    assert.throws(() => algorand({ address: payTo })(elsewhere), { code: "bad-form", message: /no public network/ });
    is(await buyer.ask(`${seller.url}/x402`), "agreement-offered", "open", "not-moved");
  });
});
