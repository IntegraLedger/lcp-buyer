// What is Hedera's own: what is refused before anything is signed, what a key has to be, and how long an act lives. What holds for every
// ledger that signs once is in ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { hedera } from "@integraledger/lcp-buyer/hedera";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, is, isBought, meet } from "./meet.mjs";

const ON_IT = "hedera:testnet";
const ON = { sells: "on-ledger", on: ["hedera"] };
const H = new Uint8Array(32).fill(7);
const asked = { facts: 0, act: 0, text: 0 };
const { signal } = new AbortController();
const REQUEST = {
  ...{ scheme: "exact", network: "hedera:testnet", asset: "0.0.4004", amount: "10000", payTo: "0.0.6006" },
  ...{ maxTimeoutSeconds: 60, extra: { feePayer: "0.0.7007" } },
};
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const life = (seconds, now = NOW) => ({ now, seconds });
const make = async (own = {}, request = REQUEST, as = life(60)) => {
  const { x402 } = LEDGERS.hedera.open(own, asked)(ON_IT);
  const made = await (await x402.prepare(request, H, { ...as, signal }))();
  return { ...made, read: await LEDGERS.hedera.read(made.payload) };
};

describe("Hedera", { timeout: LIMIT }, () => {
  it("each kind of account pays, collects again, and proves by a text that it holds its key", async (t) => {
    for (const account of LEDGERS.hedera.accounts) {
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { account } });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here", account);
      assert.equal(seller.proofs, 2, account);
      assert.equal(seller.acts[0].signer, settings.ledgers[ON_IT](ON_IT).address);
    }
  });

  it("an act is one transfer of the price, from this account to the payee, whose fee another pays", async () => {
    for (const asset of ["0.0.0", "0.0.4004"]) {
      const { read } = await make({}, { ...REQUEST, asset });
      const { from, to, amount, feePayer, maxFee, bodies, asset: moved } = read.act;
      assert.deepEqual([moved, to, amount, feePayer, maxFee], [asset, "0.0.6006", 10_000n, "0.0.7007", 100_000_000n]);
      assert.equal(from, read.signer);
      assert.deepEqual(
        bodies.map(({ node }) => node),
        ["0.0.3", "0.0.4"],
      );
    }
  });

  it("it began ten seconds ago, and ends when the price does: at the most 180 seconds after it began", async () => {
    for (const [seconds, lives, ends] of [
      [60, 70n, "2026-12-30T12:01:00.000Z"],
      [170, 180n, "2026-12-30T12:02:50.000Z"],
      [171, 180n, "2026-12-30T12:02:50.000Z"],
      [31_536_000, 180n, "2026-12-30T12:02:50.000Z"],
    ]) {
      const { read, until, untilIsEstimated } = await make({}, REQUEST, life(seconds));
      assert.equal(read.begins.toISOString(), "2026-12-30T11:59:50.000Z");
      assert.deepEqual([read.act.validDuration, until.toISOString(), untilIsEstimated], [lives, ends, undefined]);
      assert.deepEqual(until, read.until);
    }
  });

  it("two acts never have one name: the ledger takes each name once", async () => {
    const named = await Promise.all(Array.from({ length: 50 }, () => make()));
    assert.equal(new Set(named.map(({ read }) => read.nonce)).size, 50);
  });

  it("a clock that is ahead: the act is refused for now, and the same one is taken when its time has begun", async (t) => {
    const ahead = 15_000;
    const { seller, buyer, asked: its } = await meet(t, { seller: ON, clock: () => Date.now() + ahead });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    const told = await buyer.accept(h);
    is(told, "payment-not-accepted", "open", "not-taken");
    assert.equal(told.reason, "its time has not begun");
    seller.clock = () => Date.now() + ahead;
    isBought(await buyer.accept(h));
    assert.deepEqual([its.act, seller.acts.length], [1, 1]);
  });

  it("what is refused before anything is signed", async (t) => {
    const { address, x402 } = LEDGERS.hedera.open({}, asked)(ON_IT);
    const { extra } = REQUEST;
    for (const [change, why] of [
      [{ extra: { ...extra, feePayer: address } }, /fee is to be paid by this buyer's own account/],
      [{ payTo: address }, /pays this buyer's own account/],
      [{ extra: {} }, /the fee's payer is not named/],
      [{ payTo: "0x00000000000000000000000000000000000000a1" }, /the account is not named/],
      [{ asset: "HBAR" }, /the asset is not named/],
      [{ amount: "0" }, /cannot move nothing/],
      [{ scheme: "upto" }, /scheme/],
      [{ network: "hedera" }, /network/],
      [{ extra: { ...extra, assetTransferMethod: "erc20" } }, /./],
    ]) {
      assert.match(whyNot(x402, { ...REQUEST, ...change }, H) ?? "", why, JSON.stringify(change));
    }
    assert.equal(whyNot(x402, REQUEST, H), undefined);
    // An offer that has the buyer pay its fee is told as one that cannot be paid, and the signer is asked for nothing.
    const own = {
      address: "0.0.7007",
      key: "unknown",
      sign: () => assert.fail("asked"),
      signText: () => assert.fail(),
    };
    const ledgers = { "hedera:testnet": hedera({ ...own, facts: () => assert.fail("asked") }) };
    const { seller, buyer } = await meet(t, { seller: ON, ledgers });
    is(await buyer.ask(`${seller.url}/x402`), "cannot-pay", undefined, "not-moved");
  });

  it("signed by another key, by one key too few, or over other bytes: an error, and nothing is sent", async (t) => {
    const wrong = [
      [{ key: { kind: "ed25519", publicKey: new Uint8Array(32).fill(1) } }, "wrong-signer"],
      [{ account: "list", key: { kind: "ed25519", publicKey: new Uint8Array(32).fill(1) } }, "wrong-signer"],
      [
        {
          by: {
            sign: () => ({ kind: "ed25519", publicKey: new Uint8Array(32).fill(1), signature: new Uint8Array(64) }),
          },
        },
        "wrong-signer",
      ],
      [
        {
          by: {
            sign: () => ({ kind: "ed25519", publicKey: new Uint8Array(32).fill(1), signature: new Uint8Array(0) }),
          },
        },
      ],
    ];
    for (const [own, code] of wrong) {
      const { seller, buyer, sent } = await meet(t, { seller: ON, own });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      await assert.rejects(buyer.accept(h), code === undefined ? undefined : { code });
      assert.deepEqual([sent.filter(({ pays }) => pays).length, buyer.record(h).sent.length], [0, 0]);
    }
  });

  it("an account says its key, or that it cannot; and `unknown` still holds each signature against the key beside it", async (t) => {
    const { key: _, ...none } = { address: "0.0.5", key: "unknown", facts() {}, sign() {}, signText() {} };
    assert.throws(() => hedera(none), { code: "wrong-type", message: /say the account's `key`, or "unknown"/ });
    assert.throws(() => hedera({ ...none, key: "unknown", address: "0x05" }), { code: "bad-form" });
    // An account that is given for a network that is not Hedera's is an error when the buyer is made.
    const ledgers = { "hedera:tesnet": hedera({ ...none, key: "unknown" }) };
    assert.throws(() => lcpBuyer({ ledgers }), { code: "bad-form", message: /no network of Hedera: hedera:tesnet/ });
    const { seller, buyer } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { key: "unknown" } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    isBought(await buyer.accept(h));
    assert.equal((await buyer.continue(h)).goods, "here");
    const forged = () => ({ kind: "ed25519", publicKey: new Uint8Array(32).fill(1), signature: new Uint8Array(64) });
    const { prover } = LEDGERS.hedera.open({ key: "unknown", by: { sign: forged } }, asked)(ON_IT);
    await assert.rejects(prover.signText("a text"), { code: "wrong-signer" });
  });
});
