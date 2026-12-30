// What is the XRP Ledger's own: an account that pays the ledger's fee, a payment that uses up a number or a ticket, currencies that
// somebody issues, and a key that is not the one an address is made of. What holds for every ledger that signs once is in
// ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { xrpl } from "@integraledger/lcp-buyer/xrpl";
import * as keypairs from "ripple-keypairs";
import { hexToBytes } from "viem";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, is, isBought, meet, saysNo } from "./meet.mjs";

const { network, payTo, extra } = LEDGERS.xrpl;
const ON = { sells: "on-ledger", on: ["xrpl"] };
const ISSUER = "rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq";
const H = new Uint8Array(32).fill(7);
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const REQUEST = { scheme: "exact", network, asset: "XRP", amount: "10000", payTo, maxTimeoutSeconds: 60, extra };
const make = async (own = {}, change = {}, seconds = 60) => {
  const { x402 } = LEDGERS.xrpl.open(own, none())(network);
  const requirement = { ...REQUEST, ...change };
  assert.equal(whyNot(x402, requirement, H), undefined);
  const made = await (await x402.prepare(requirement, H, { now: NOW, seconds, signal }))();
  return { ...made, read: await LEDGERS.xrpl.read(made.payload) };
};

describe("the XRP Ledger", { timeout: LIMIT }, () => {
  it("each kind of account pays, collects again, and proves by its key that it holds it", async (t) => {
    for (const account of LEDGERS.xrpl.accounts) {
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { account } });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here", account);
      assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address);
    }
  });

  it("the buyer is told, before it accepts, that the ledger's fee is its own", async (t) => {
    const { seller, buyer } = await meet(t, { seller: ON });
    const { next } = await buyer.ask(`${seller.url}/x402`);
    assert.match(next, /The ledger's own fee is yours to pay beside the price/);
    for (const other of ["hedera", "stellar"]) {
      const all = await meet(t, { seller: { ...ON, on: [other] } });
      saysNo(await all.buyer.ask(`${all.seller.url}/x402`), "own-fee");
    }
  });

  it("an act is one payment of the price, with the fee and the number that the setting gave", async () => {
    const { read, until, untilIsEstimated } = await make();
    const { from, to, amount, fee, number, byTicket, lastLedger, sendMax, destinationTag } = read.act;
    assert.deepEqual([from, to, amount, fee], [read.signer, payTo, "10000", 12n]);
    assert.deepEqual([number, byTicket, sendMax, destinationTag], [688_311, false, undefined, undefined]);
    assert.deepEqual([lastLedger, until.toISOString(), untilIsEstimated], [688_362, "2026-12-30T12:02:00.500Z", true]);
  });

  it("by a ticket where the seller asks for one, and to the tag that it names", async () => {
    const asked = [];
    const alter = (own, { byTicket }) => (asked.push(byTicket), { ...own, number: 77 });
    const { read } = await make(
      { alter },
      { extra: { ...extra, assetTransferMethod: "ticketSequence", destinationTag: 5 } },
    );
    assert.deepEqual([read.act.number, read.act.byTicket, read.act.destinationTag, asked], [77, true, 5, [true]]);
  });

  it("a currency that somebody issues: the amount can have decimals, and no more of it is given than that", async () => {
    const { read } = await make({}, { asset: "USD", amount: "0.25", extra: { ...extra, issuer: ISSUER } });
    const priced = { currency: "USD", issuer: ISSUER, value: "0.25" };
    assert.deepEqual([read.act.amount, read.act.sendMax], [priced, priced]);
  });

  it("what is refused before anything is signed", () => {
    const { address, x402 } = LEDGERS.xrpl.open({}, none())(network);
    for (const [change, why] of [
      [{ payTo: address }, /pays this buyer's own account/],
      [{ extra: {} }, /does not say that the buyer pays the ledger's fee/],
      [{ payTo: "0.0.5" }, /not one of the XRP Ledger/],
      [{ asset: "USD" }, /who issues its currency/],
      [{ asset: "USD", extra: { ...extra, issuer: "0.0.5" } }, /who issues its currency/],
      [{ asset: "USD", amount: "a lot", extra: { ...extra, issuer: ISSUER } }, /amount/],
      [{ amount: "0" }, /cannot move nothing/],
      [{ amount: "0.5" }, /not a whole number/],
      [{ extra: { ...extra, invoiceId: "7" } }, /where H has to stand/],
      [{ extra: { ...extra, assetTransferMethod: "escrow" } }, /./],
      [{ scheme: "upto" }, /scheme/],
    ]) {
      assert.match(whyNot(x402, { ...REQUEST, ...change }, H) ?? "", why, JSON.stringify(change));
    }
    assert.equal(whyNot(x402, REQUEST, H), undefined);
  });

  it("signed by another key: an error, and nothing is sent; and a key that is not the address's own has to be named so", async (t) => {
    const other = keypairs.deriveKeypair(keypairs.generateSeed());
    const { seller, buyer, sent, settings } = await meet(t, { seller: ON, own: { by: other } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    await assert.rejects(buyer.accept(h));
    assert.deepEqual([sent.filter(({ pays }) => pays).length, buyer.record(h).sent.length], [0, 0]);
    const { prover } = settings.ledgers[network](network);
    await assert.rejects(prover.signText("Legal Context Protocol"), { code: "wrong-signer" });
    const publicKey = hexToBytes(`0x${other.publicKey}`);
    const own = keypairs.deriveAddress(other.publicKey);
    assert.throws(() => xrpl({ address: payTo, publicKey }), { code: "wrong-signer", message: /isRegularKey/ });
    assert.throws(() => xrpl({ address: own, publicKey, isRegularKey: true }), { code: "wrong-signer" });
    assert.throws(() => xrpl({ address: "0.0.5", publicKey }), { code: "bad-form" });
    assert.throws(() => xrpl({ address: own, publicKey })("xrpl:main"), { code: "bad-form", message: /no network of/ });
  });

  it("marked as an agreement alone: for one drop it is one, and for more, or in an issued currency, it is not", async (t) => {
    const { seller, buyer } = await meet(t, { seller: { ...ON, sells: "by-card" } });
    const { price, next } = await buyer.ask(`${seller.url}/x402`);
    assert.deepEqual([price.amount, price.agreesOnly], ["1", true]);
    assert.match(next, /moves 1 of XRP with it/);
    const { x402 } = LEDGERS.xrpl.open({}, none())(network);
    const issued = { asset: "USD", amount: "1", extra: { ...extra, issuer: ISSUER } };
    assert.deepEqual(
      [{ amount: "1" }, { amount: "2" }, issued].map((one) => x402.isLeast({ ...REQUEST, ...one })),
      [true, false, false],
    );
    const dear = await meet(t, { seller: { ...ON, sells: "by-card", least: "2" } });
    is(await dear.buyer.ask(`${dear.seller.url}/x402`), "cannot-pay", undefined, "not-moved");
  });
});
