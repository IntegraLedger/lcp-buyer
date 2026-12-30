// What is Stellar's own: how far away the end of an act is, and what an account that is a contract signs. What holds for every ledger that
// signs once is in ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { stellar } from "@integraledger/lcp-buyer/stellar";
import {
  Asset,
  Keypair,
  Networks,
  buildAuthorizationEntryPreimage,
  hash,
  nativeToScVal,
  xdr,
} from "@stellar/stellar-sdk/base";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, is, isBought, meet } from "./meet.mjs";

const { network, asset, payTo, extra } = LEDGERS.stellar;
const ON = { sells: "on-ledger", on: ["stellar"] };
const H = new Uint8Array(32).fill(7);
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const REQUEST = { scheme: "exact", network, asset, amount: "10000", payTo, maxTimeoutSeconds: 60, extra };
const make = async (own = {}, request = REQUEST, seconds = 60) => {
  const { x402 } = LEDGERS.stellar.open(own, none())(network);
  const made = await (await x402.prepare(request, H, { now: NOW, seconds, signal }))();
  return { ...made, read: await LEDGERS.stellar.read(made.payload) };
};

describe("Stellar", { timeout: LIMIT }, () => {
  it("each kind of account pays, collects again, and proves that it holds its account", async (t) => {
    for (const account of LEDGERS.stellar.accounts) {
      const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true }, own: { account } });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      isBought(await buyer.accept(h));
      assert.equal((await buyer.continue(h)).goods, "here", account);
      assert.equal(seller.proofs, 2, account);
      assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address);
    }
  });

  it("an act is one transfer of the price, from this account to the payee, in the token that was asked for", async () => {
    const { read } = await make();
    const { contract, from, to, amount } = read.act;
    assert.deepEqual([contract, to, amount, from], [asset, payTo, 10_000n, read.signer]);
    const [one, two] = [read, (await make()).read];
    assert.notEqual(one.nonce, two.nonce);
  });

  it("its last ledger is as many away as the price lives, at five seconds each, and the end is told about, with room", async () => {
    for (const [seconds, ledgers, ends] of [
      [60, 12, "2026-12-30T12:02:00.500Z"],
      [64, 12, "2026-12-30T12:02:08.500Z"],
      [3, 1, "2026-12-30T12:00:06.500Z"],
      [86_400, 17_280, "2027-01-01T12:00:00.500Z"],
    ]) {
      const { read, until, untilIsEstimated } = await make({}, REQUEST, seconds);
      assert.deepEqual([read.act.lastLedger, until.toISOString(), untilIsEstimated], [6_375_300 + ledgers, ends, true]);
    }
  });

  it("a contract proves by a whole authorization: of a transfer of nothing to itself, with the text under it", async () => {
    const seen = [];
    const signed = (it) => (seen.push(it), new Uint8Array(64).fill(3));
    const account = LEDGERS.stellar.open({ account: "contract", by: { sign: signed } }, none());
    const text = "Legal Context Protocol\nCollect again\nH: 0x07\nAt: 2026-12-30T12:00:00Z";
    for (const [on, passphrase] of [
      [network, Networks.TESTNET],
      ["stellar:pubnet", Networks.PUBLIC],
    ]) {
      const { address, prover } = account(on);
      const entry = xdr.SorobanAuthorizationEntry.fromXdr(await prover.signText(text));
      const { root_invocation: call, credentials } = entry.toJson();
      const coin = Asset.native().contractId(passphrase);
      assert.deepEqual(call.function.contract_fn, {
        contract_address: coin,
        function_name: "transfer",
        args: [{ address }, { address }, { i128: "0" }],
      });
      assert.deepEqual(call.sub_invocations, [
        {
          function: {
            contract_fn: {
              contract_address: coin,
              function_name: "lcp",
              args: [nativeToScVal(text, { type: "string" }).toJson()],
            },
          },
          sub_invocations: [],
        },
      ]);
      // The text stands there with its line feeds.
      assert.ok(new TextDecoder("latin1").decode(entry.toXdr()).includes(text));
      const { signature_expiration_ledger: last, signature, address: by } = credentials.address_v2;
      assert.deepEqual([by, last], [address, 6_375_360]);
      assert.deepEqual(signature, { map: [{ key: { symbol: "sig" }, val: { bytes: "03".repeat(64) } }] });
      // What was signed is what the ledger has the contract judge.
      assert.deepEqual(seen.at(-1), hash(buildAuthorizationEntryPreimage(entry, last, passphrase).toXdr()));
    }
  });

  it("what is refused before anything is signed", async (t) => {
    const { address, x402 } = LEDGERS.stellar.open({}, none())(network);
    for (const [change, why] of [
      [{ payTo: address }, /pays this buyer's own account/],
      [{ payTo: "0.0.5" }, /not one of Stellar/],
      [{ asset: "USDC" }, /not named by its contract/],
      [{ asset: payTo }, /not named by its contract/],
      [{ amount: "0" }, /move nothing/],
      [{ scheme: "upto" }, /scheme/],
      [{ network: "stellar:futurenet" }, /network/],
    ]) {
      assert.match(whyNot(x402, { ...REQUEST, ...change }, H) ?? "", why, JSON.stringify(change));
    }
    assert.equal(whyNot(x402, REQUEST, H), undefined);
    const own = {
      facts: () => assert.fail("asked"),
      sign: () => assert.fail("asked"),
      signText: () => assert.fail("asked"),
    };
    const { seller, buyer } = await meet(t, {
      seller: ON,
      ledgers: { [network]: stellar({ ...own, address: payTo }) },
    });
    is(await buyer.ask(`${seller.url}/x402`), "cannot-pay", undefined, "not-moved");
  });

  it("signed by another key: an error, and nothing is sent; and an account says what it is", async (t) => {
    const other = Keypair.random();
    const by = { sign: (it) => other.sign(it) };
    const { seller, buyer, sent, settings } = await meet(t, { seller: ON, own: { by } });
    const { h } = await buyer.ask(`${seller.url}/x402`);
    await assert.rejects(buyer.accept(h), { code: "wrong-signer" });
    assert.deepEqual([sent.filter(({ pays }) => pays).length, buyer.record(h).sent.length], [0, 0]);
    await assert.rejects(settings.ledgers[network](network).prover.signText("a text"), { code: "wrong-signer" });
    assert.throws(() => stellar({ address: "0.0.5" }), { code: "bad-form" });
    assert.throws(() => stellar({ address: payTo })("stellar:mainnet"), { code: "bad-form", message: /no network of/ });
    assert.throws(() => stellar({ address: asset }), { code: "wrong-type", message: /says `type: "smart"`/ });
    assert.throws(() => stellar({ address: payTo, type: "smart" }), { code: "wrong-type" });
  });
});
