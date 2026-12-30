// What is Tempo's own: who pays the ledger's fee, whose account signs, and how long an act lives. What holds for every ledger that signs
// once is in ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readHashHex } from "@integraledger/lcp-core";
import { tempo } from "@integraledger/lcp-buyer/tempo";
import { encodeRequest } from "@integraledger/lcp/protocols/mpp";
import { requestFor } from "@integraledger/lcp/pairings/mpp-charge-tempo";
import { LEDGERS } from "./ledgers.mjs";
import { LIMIT, is, isBought, meet } from "./meet.mjs";

const { network, asset, payTo } = LEDGERS.tempo;
const ON = { sells: "on-ledger", on: ["tempo"] };
const H = `0x${"07".repeat(32)}`;
const OTHER = `0x${"08".repeat(32)}`;
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const challengeOf = ({ memo = H, feePayer = true, change = {}, ...terms } = {}) => {
  const asks = { amount: "10000", currency: asset, recipient: payTo, network, feePayer, ...terms };
  const request = { ...requestFor(asks, readHashHex(memo)), ...change };
  const challenge = {
    id: "one",
    realm: "the seller",
    method: "tempo",
    intent: "charge",
    request: encodeRequest(request),
  };
  return { request, challenge };
};
const make = async (own = {}, challenge = challengeOf(), seconds = 60) => {
  const { mpp } = LEDGERS.tempo.open(own, none())(network);
  const { payload, until } = await (await mpp.prepare(challenge, readHashHex(H), { now: NOW, seconds, signal }))();
  return { until, ...(await LEDGERS.tempo.read(payload)) };
};

describe("Tempo", { timeout: LIMIT }, () => {
  it("each kind of account pays, collects again, and proves that it holds its account", async (t) => {
    for (const account of LEDGERS.tempo.accounts) {
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { account } });
      const { h } = await buyer.ask(`${seller.url}/mpp`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here", account);
      assert.equal(seller.proofs, 2);
      assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address.toLowerCase());
    }
  });

  it("an act is one transfer of the price, whose fee another pays, and it takes no number of the account's", async () => {
    const { act } = await make();
    assert.deepEqual([act.token, act.to, act.amount, act.chainId], [asset, payTo, 10_000n, 42_431n]);
    assert.deepEqual([act.feePayerSignature, act.feeToken, act.accessList], ["requested", null, []]);
    assert.deepEqual([act.maxFeePerGas, act.maxPriorityFeePerGas, act.gasLimit], [40_000_000_000n, 0n, 200_000n]);
    assert.deepEqual([act.nonceKey, act.nonce, act.validAfter], [2n ** 256n - 1n, 0n, null]);
  });

  it("the seller does not pay the fee: the buyer does, in the token that it names, and nothing is signed without one", async () => {
    const challenge = challengeOf({ feePayer: false });
    const feeToken = "0x20c0000000000000000000000000000000000001";
    const { act } = await make({ fee: { feeToken } }, challenge);
    assert.deepEqual([act.feePayerSignature, act.feeToken], ["none", feeToken]);
    const asked = none();
    const { mpp } = LEDGERS.tempo.open({}, asked)(network);
    const missing = { code: "wrong-type", message: /has to name a `feeToken`/ };
    await assert.rejects(mpp.prepare(challenge, readHashHex(H), { now: NOW, seconds: 60, signal }), missing);
    assert.equal(asked.act, 0);
    // Where the seller pays it, a token that is named all the same is not the buyer's to choose.
    assert.equal((await make({ fee: { feeToken } })).act.feeToken, null);
  });

  it("it ends when the price does: at the most 290 seconds from now", async () => {
    for (const [seconds, ends] of [
      [60, "2026-12-30T12:01:00.000Z"],
      [290, "2026-12-30T12:04:50.000Z"],
      [291, "2026-12-30T12:04:50.000Z"],
      [31_536_000, "2026-12-30T12:04:50.000Z"],
    ]) {
      const { act, until } = await make({}, challengeOf(), seconds);
      assert.deepEqual([until.toISOString(), Number(act.validBefore) * 1000], [ends, Date.parse(ends)]);
    }
  });

  it("what is refused before anything is signed", async (t) => {
    const { address, mpp } = LEDGERS.tempo.open({}, none())(network);
    const ownMode = {
      ...requestFor({ amount: "1", currency: asset, recipient: payTo, network, feePayer: true }, readHashHex(H)),
    };
    ownMode.methodDetails = { ...ownMode.methodDetails, supportedModes: ["push"] };
    for (const [challenge, why] of [
      [challengeOf({ memo: OTHER }), /memo is not the H of the agreement/],
      [challengeOf({ recipient: address }), /pays this buyer's own account/],
      [challengeOf({ recipient: "0x05" }), /the account is not an address/],
      [challengeOf({ currency: "usd" }), /the token is not an address/],
    ]) {
      assert.match(mpp.whyNot(challenge, readHashHex(H)) ?? "", why);
    }
    assert.equal(mpp.whyNot(challengeOf(), readHashHex(H)), undefined);
    assert.throws(() => mpp.network(challengeOf({ change: ownMode }).request), /supportedModes/);
    assert.throws(() => LEDGERS.tempo.open({}, none())("tempo:1"), {
      code: "bad-form",
      message: /no network of Tempo/,
    });
    const { seller, buyer } = await meet(t, { seller: ON });
    seller.units = "10000.5";
    is(await buyer.ask(`${seller.url}/mpp`), "cannot-pay", undefined, "not-moved");
  });

  it("signed by another account, or by one of which only the ledger can say it: an error, and nothing is sent", async (t) => {
    for (const own of [{ address: payTo.replace("a1", "a2") }, { account: "owners", type: false }]) {
      const { seller, buyer, sent } = await meet(t, { seller: ON, own });
      const { h } = await buyer.ask(`${seller.url}/mpp`);
      await assert.rejects(buyer.accept(h), { code: "wrong-signer" });
      assert.deepEqual([sent.filter(({ pays }) => pays).length, buyer.record(h).sent.length], [0, 0]);
    }
    assert.throws(() => tempo({ address: "0.0.5" }), { code: "bad-form" });
  });
});
