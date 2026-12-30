// What is Solana's own: an act that lives as long as its blockhash, the memo of each protocol, the token accounts, and an agreement
// alone for 0. What holds for every ledger that signs once is in ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { solana } from "@integraledger/lcp-buyer/solana";
import * as byMpp from "@integraledger/lcp/pairings/mpp-charge-solana";
import { hashInPlace, tokenAccountOf } from "@integraledger/lcp/rails/solana";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, asks, cardRequest, is, isBought, meet, sendings } from "./meet.mjs";

const { network, payTo, asset, feePayer, extraFor, requestFor } = LEDGERS.solana;
const ON = { sells: "on-ledger", on: ["solana"] };
const H = new Uint8Array(32).fill(7);
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const REQUIREMENT = {
  ...{ scheme: "exact", network, asset, amount: "10000", payTo, maxTimeoutSeconds: 60 },
  extra: extraFor(H),
};
const CHARGE = requestFor({ amount: "10000", currency: asset, recipient: payTo, network }, H);
/** Both ways to ask for the same, each with a change. */
const ASKED = {
  x402: (change = {}, extra = {}) => ({ ...REQUIREMENT, ...change, extra: { ...REQUIREMENT.extra, ...extra } }),
  mpp: (change = {}, details = {}) => ({
    request: { ...CHARGE, ...change, methodDetails: { ...CHARGE.methodDetails, ...details } },
  }),
};
const open = (own = {}) => LEDGERS.solana.open(own, none())(network);
const make = async (by, own, asked = ASKED[by](), seconds = 60) => {
  const ledger = open(own);
  assert.equal(whyNot(ledger[by], asked, H), undefined);
  const made = await (await ledger[by].prepare(asked, H, { now: NOW, seconds, signal }))();
  return { ...made, address: ledger.address, read: await LEDGERS.solana.read(made.payload) };
};

describe("Solana", { timeout: LIMIT }, () => {
  for (const by of ["x402", "mpp"]) {
    it(`${by}: pays, collects again, and proves by a text that it holds its key`, async (t) => {
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true } });
      const { h } = await buyer.ask(`${seller.url}/${by}`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here");
      assert.equal(seller.proofs, 2);
      assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address);
    });

    it(`${by}: an act is one transfer of the price between the token accounts of the two, whose fee another pays`, async () => {
      const { address, read } = await make(by);
      const { act } = read;
      const accounts = [await tokenAccountOf(address, asset), await tokenAccountOf(payTo, asset)];
      assert.deepEqual([act.from, act.to, act.mint, act.amount, act.decimals], [...accounts, asset, 10_000n, 6]);
      assert.deepEqual([act.feePayer, act.signer], [feePayer, address]);
      assert.deepEqual([act.computeUnitLimit, act.microLamportsPerComputeUnit], [20_000, 1n]);
    });

    it(`${by}: it names the blockhash that it is given, and is told as good for 80 seconds whatever the price says`, async () => {
      const blockhash = "11111111111111111111111111111112";
      const given = [];
      const alter = (own, asked) => (given.push(asked), { ...own, blockhash });
      for (const seconds of [40, 60, 3600]) {
        const { read, until, untilIsEstimated } = await make(by, { alter }, ASKED[by](), seconds);
        assert.equal(read.act.lifetime, blockhash);
        assert.deepEqual([until.toISOString(), untilIsEstimated], ["2026-12-30T12:01:20.500Z", true]);
        assert.deepEqual(given.pop(), { token: asset, seconds, signal });
      }
    });

    it(`${by}: a price that is to live for less than an act does: an error, and nothing is asked`, async () => {
      const asked = none();
      const ledger = LEDGERS.solana.open({}, asked)(network);
      const life = { now: NOW, seconds: 39, signal };
      await assert.rejects(ledger[by].prepare(ASKED[by](), H, life), { code: "bad-form", message: /about 40 seconds/ });
      assert.deepEqual(asked, none());
    });

    it(`${by}: a signature of another key, or of other bytes: an error, and nothing is given`, async () => {
      const forged = { by: { sign: () => new Uint8Array(64).fill(1) } };
      await assert.rejects(make(by, forged), { code: "wrong-signer" });
      await assert.rejects(open(forged).prover.signText("a text"), { code: "wrong-signer" });
    });

    it(`${by}: an agreement alone is for 0, and moves nothing`, async (t) => {
      const answers = async ({ pays, byCard, go }) => (pays && !byCard ? (await go(), asks(cardRequest())) : undefined);
      // The mark says no more than the amount does.
      for (const marks of [false, true]) {
        const seller = { sells: "by-card", on: ["solana"], least: "0", marks };
        const all = await meet(t, { seller, answers });
        const offered = await all.buyer.ask(`${all.seller.url}/${by}`);
        assert.deepEqual([offered.price.amount, offered.price.agreesOnly], ["0", true]);
        const agreed = await all.buyer.accept(offered.h);
        is(agreed, "agreed", "open", "not-moved");
        assert.equal(agreed.agreedFor, undefined);
        // The card's payment is put under it by a text.
        await all.buyer.accept(offered.h, { pays: agreed.prices[0].id, ...sendings(1) });
        assert.deepEqual([all.asked.act, all.asked.text, all.seller.acts[0].amount], [1, 1, "0"]);
      }
    });
  }

  it("x402: what is marked as an agreement alone and moves anything is neither that nor a price", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { sells: "by-card", on: ["solana"], least: "1" } });
    const told = await buyer.ask(`${seller.url}/x402`);
    is(told, "cannot-pay", undefined, "not-moved");
    assert.match(told.reason, /called an agreement alone, and asks for more than that moves/);
  });

  it("what is refused before anything is signed", () => {
    const ledger = open();
    const other = new Uint8Array(32).fill(8);
    for (const [by, asked, why] of [
      ["x402", ASKED.x402({}, { memo: hashInPlace(other) }), /memo is not the H/],
      ["x402", ASKED.x402({}, { memo: undefined }), /memo is not the H/],
      ["x402", ASKED.x402({}, { splits: [{ recipient: payTo, amount: "1" }] }), /splits/],
      ["x402", ASKED.x402({}, { transactionVersions: ["legacy"] }), /transactionVersions/],
      ["x402", ASKED.x402({ scheme: "upto" }), /upto/],
      ["x402", ASKED.x402({ asset: "USDC" }), /the token is not an address of Solana: USDC/],
      ["x402", ASKED.x402({ payTo: "the shop" }), /the account is not an address of Solana: the shop/],
      ["x402", ASKED.x402({ payTo: ledger.address }), /it pays this buyer's own account/],
      ["x402", ASKED.x402({}, { feePayer: undefined }), /the fee's payer is not an address of Solana/],
      ["x402", ASKED.x402({}, { feePayer: ledger.address }), /fee is to be paid by this buyer/],
      ["x402", ASKED.x402({ amount: "0.5" }), /not a whole number/],
      ["mpp", ASKED.mpp({ externalId: hashInPlace(other) }), /memo is not the H/],
      ["mpp", ASKED.mpp({ currency: "USDC" }), /the token is not an address of Solana: USDC/],
      ["mpp", ASKED.mpp({ recipient: ledger.address }), /it pays this buyer's own account/],
      ["mpp", ASKED.mpp({}, { feePayerKey: ledger.address }), /fee is to be paid by this buyer/],
      ["mpp", ASKED.mpp({ amount: "05" }), /not a whole number/],
    ])
      assert.match(whyNot(ledger[by], asked, H), why);
  });

  it("a charge whose fee the buyer is to pay, or of another token program, is a price it cannot pay, with the reason", () => {
    const { mpp } = open();
    for (const details of [{ feePayer: false }, { tokenProgram: "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb" }])
      assert.match(whyNot(mpp, ASKED.mpp({}, details), H), /a fee that the buyer pays, or does not name/);
  });

  it("a wrong setting is an error when it is given", () => {
    const setting = { address: payTo, facts: () => {}, sign: () => {} };
    assert.throws(() => solana({ ...setting, address: "0x00" }), {
      code: "bad-form",
      message: /not an account of Solana/,
    });
    assert.throws(() => solana(setting)("solana:devnet"), { code: "bad-form", message: /no network of Solana/ });
    assert.equal(byMpp.NETWORKS[network], "devnet");
  });
});
