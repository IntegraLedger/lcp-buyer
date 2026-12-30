// What is Cardano's own: the transaction that a buyer composes from what its account holds, by the ledger's real numbers; tokens and the
// coin that goes with them; slots; and a text signed as a wallet signs it. What holds for every ledger that signs once is in
// ledger.test.mjs, with this ledger's acts too.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cardano } from "@integraledger/lcp-buyer/cardano";
import { readAddress, writeAddress } from "@integraledger/lcp/rails/cardano";
import { LEDGERS, whyNot } from "./ledgers.mjs";
import { LIMIT, isBought, meet } from "./meet.mjs";

const { network, payTo, extra } = LEDGERS.cardano;
const ON = { sells: "on-ledger", on: ["cardano"] };
const H = new Uint8Array(32).fill(7);
const NOW = Date.parse("2026-12-30T12:00:00.500Z");
const { signal } = new AbortController();
const none = () => ({ facts: 0, act: 0, text: 0 });
const REQUEST = { scheme: "exact", network, asset: "lovelace", amount: "1500000", payTo, maxTimeoutSeconds: 60, extra };
// The numbers of both public networks, as an indexer gave them on 2026-12-30.
const RATES = { fee: 155_381n, feePerByte: 44n, coinPerByte: 4310n };
const [DOLLAR, OTHER] = ["aa", "bb"].map((byte) => `${byte.repeat(28)}.555344`);
let place = 0;
const holding = (lovelace, tokens = {}) => ({ id: `${"0e".repeat(32)}#${place++}`, holds: { lovelace, ...tokens } });
const leastIn = ({ size }) => (160n + BigInt(size)) * RATES.coinPerByte;

/** Makes a payment from these outputs, and holds it to the ledger's rules. */
const make = async (unspent, change = {}, own = {}) => {
  const account = LEDGERS.cardano.open({ ...own, alter: () => ({ unspent, rates: RATES }) }, none());
  const { address, x402 } = account(network);
  const requirement = { ...REQUEST, ...change };
  assert.equal(whyNot(x402, requirement, H), undefined);
  const made = await (await x402.prepare(requirement, H, { now: NOW, seconds: 60, signal }))();
  const { act } = await LEDGERS.cardano.read(made.payload);
  const spent = act.inputs.map((id) => unspent.find((one) => one.id === id));
  const [paid, kept, ...more] = act.outputs;
  assert.deepEqual([paid.address, kept.address, more.length], [payTo, address, 0]);
  assert.equal(String(paid.holds[requirement.asset]), requirement.amount);
  // Nothing is lost: what goes in goes out, but for the fee.
  const assets = new Set([...spent, ...act.outputs].flatMap(({ holds }) => Object.keys(holds)));
  const sum = (all, asset) => all.reduce((so, { holds }) => so + (holds[asset] ?? 0n), 0n);
  for (const asset of assets)
    assert.equal(sum(spent, asset), sum(act.outputs, asset) + (asset === "lovelace" ? act.fee : 0n), asset);
  // The fee is enough, and no more than some bytes of it are given away.
  const over = act.fee - (RATES.fee + RATES.feePerByte * BigInt(act.size));
  assert.ok(over >= 0n && over <= 44n * 9n, `the fee is ${over} over the least`);
  for (const each of act.outputs) assert.ok(each.holds.lovelace >= leastIn(each), "an output holds its least");
  return { ...made, act, spent, paid, kept };
};

describe("Cardano", { timeout: LIMIT }, () => {
  it("pays, collects again, and proves by a text, as a wallet signs one, that it holds its key", async (t) => {
    const { seller, buyer, settings } = await meet(t, { seller: { ...ON, asksForProof: true } });
    const { h, next } = await buyer.ask(`${seller.url}/x402`);
    assert.match(
      next,
      /fee is yours to pay beside the price, and so is any coin that this ledger sends along with a token/,
    );
    isBought(await buyer.accept(h));
    assert.equal((await buyer.continue(h)).goods, "here");
    assert.equal(seller.proofs, 2);
    assert.equal(seller.acts[0].signer, settings.ledgers[network](network).address);
  });

  it("the price is paid from the largest output that holds nothing else, and the rest goes back", async () => {
    const large = holding(90_000_000n);
    const { spent, kept, paid } = await make([
      holding(5_000_000n),
      large,
      holding(100_000_000n, { [OTHER]: 5n }),
      holding(9_000_000n),
    ]);
    assert.deepEqual(spent, [large]);
    assert.deepEqual([Object.keys(paid.holds), Object.keys(kept.holds)], [["lovelace"], ["lovelace"]]);
  });

  it("as many are spent as it takes, for the price, the fee and the least of what goes back", async () => {
    assert.equal((await make([holding(1_600_000n), holding(1_500_000n), holding(1_400_000n)])).spent.length, 2);
    // The price and the fee alone would be covered by the first.
    assert.equal((await make([holding(2_000_000n), holding(1_000_000n)])).spent.length, 2);
  });

  it("a token's price goes with the least coin that its output has to hold, and other tokens go back", async () => {
    const unspent = [holding(20_000_000n), holding(1_300_000n, { [DOLLAR]: 40n, [OTHER]: 9n }), holding(3_000_000n)];
    const { paid, kept, spent } = await make(unspent, { asset: DOLLAR, amount: "25" });
    assert.deepEqual(spent, [unspent[1], unspent[0]]);
    assert.deepEqual([paid.holds[DOLLAR], kept.holds[DOLLAR], kept.holds[OTHER]], [25n, 15n, 9n]);
    assert.equal(paid.holds.lovelace, leastIn(paid));
    // All of it, and none goes back.
    const all = await make(unspent, { asset: DOLLAR, amount: "40" });
    assert.deepEqual(Object.keys(all.kept.holds).sort(), [OTHER, "lovelace"].sort());
  });

  it("the coin beside a token is enough, also where the change takes fewer bytes in the round that raises it", async () => {
    // Below 2^32 lovelace, about 4295 ADA, a number takes four bytes fewer. That hides the bytes by which the price's output grew, so
    // the fee is enough a round before that output's coin is.
    const token = `${"00".repeat(28)}.${"ab".repeat(15)}30`;
    const unspent = [holding(122_980n, { [token]: 65_573n }), holding(4_295_012_095n)];
    const { paid, kept } = await make(unspent, { asset: token, amount: "205" });
    assert.equal(paid.holds.lovelace, leastIn(paid));
    assert.ok(kept.holds.lovelace < 2n ** 32n);
  });

  it("whatever an account holds, the transaction is one that the ledger takes, or it is said that the account holds too little", async () => {
    let [seed, made, short] = [7, 0, 0];
    const next = (most) => (seed = (seed * 48_271) % 2_147_483_647) % most;
    for (let i = 0; i < 150; i++) {
      const unspent = Array.from({ length: 1 + next(8) }, () =>
        holding(BigInt([900_000 + next(4_000_000), 900_000 + next(9e9), 4_294_500_000 + next(3_000_000)][next(3)]), {
          ...(next(3) === 0 && { [DOLLAR]: BigInt(1 + next(100)) }),
          ...(next(4) === 0 && { [OTHER]: BigInt(1 + next(1e9)) }),
        }),
      );
      const isToken = next(2) === 0;
      const amount = String(isToken ? 1 + next(120) : 1_000_000 + next(3_000_000));
      try {
        await make(unspent, { asset: isToken ? DOLLAR : "lovelace", amount });
        made++;
      } catch (error) {
        assert.equal(error.code, "disagree", error.stack);
        assert.match(error.message, /unspent outputs do not hold/);
        short++;
      }
    }
    assert.ok(made > 50 && short > 10, `${made} made, ${short} too little`);
  });

  it("a price in coin that is less than an output has to hold: an error, and nothing is signed", async () => {
    const asked = none();
    const account = LEDGERS.cardano.open({ alter: () => ({ unspent: [holding(9_000_000n)], rates: RATES }) }, asked);
    const life = { now: NOW, seconds: 60, signal };
    const prepared = account(network).x402.prepare({ ...REQUEST, amount: "900000" }, H, life);
    await assert.rejects(prepared, { code: "disagree", message: /moves no less than 9\d{5} lovelace/ });
    assert.equal(asked.act, 0);
  });

  it("its end is the slot of that second, and is told two minutes later", async () => {
    const { act, until, untilIsEstimated } = await make([holding(9_000_000n)]);
    // By an indexer: the slot 142945741 of this network was at 1798628941.
    const second = Date.parse("2026-12-30T12:01:00Z") / 1000;
    assert.equal(act.validUntil, BigInt(142_945_741 + second - 1_798_628_941));
    assert.deepEqual([until.toISOString(), untilIsEstimated], ["2026-12-30T12:03:00.000Z", true]);
  });

  it("another key signs, or another's text: an error, and nothing is given", async () => {
    const unspent = [holding(9_000_000n)];
    const forged = { by: { sign: () => new Uint8Array(64).fill(1) } };
    await assert.rejects(make(unspent, {}, forged), { code: "wrong-signer" });
    // The key that signs is not the one of the address.
    const [{ address }] = [LEDGERS.cardano.open({}, none())(network)];
    await assert.rejects(make(unspent, {}, { address }), { code: "wrong-signer", message: /made of another key/ });
    const { prover } = LEDGERS.cardano.open(forged, none())(network);
    await assert.rejects(prover.signText("a text"), { code: "wrong-signer" });
  });

  it("what is refused before anything is signed", () => {
    const { address, x402 } = LEDGERS.cardano.open({}, none())(network);
    const mainnet = writeAddress(Uint8Array.of(0x61, ...new Uint8Array(28)));
    const sameKey = writeAddress(Uint8Array.of(0x00, ...readAddress(address).bytes.slice(1), ...new Uint8Array(28)));
    for (const [change, why] of [
      [{ asset: "USDM" }, /neither lovelace nor a token's name: USDM/],
      [{ amount: "0" }, /cannot move nothing/],
      [{ amount: "1.5" }, /not a whole number/],
      [{ payTo: address }, /pays this buyer's own account/],
      [{ payTo: sameKey }, /pays this buyer's own account/],
      [{ payTo: "the shop" }, /the shop/],
      [{ payTo: mainnet }, /one of another network/],
      [{ extra: { areFeesSponsored: true } }, /does not say that the buyer pays/],
      [{ extra: { ...extra, assetTransferMethod: "script" } }, /script/],
      [{ scheme: "upto" }, /upto/],
    ])
      assert.match(whyNot(x402, { ...REQUEST, ...change }, H) ?? "", why, JSON.stringify(change));
    assert.deepEqual(
      ["1", "1000000", "1000001"].map((amount) => x402.isLeast({ ...REQUEST, amount })),
      [true, true, false],
    );
    assert.equal(x402.isLeast({ ...REQUEST, asset: DOLLAR, amount: "1" }), false);
  });

  it("a wrong setting is an error when it is given", () => {
    const { address } = LEDGERS.cardano.open({}, none())(network);
    const setting = { address, publicKey: new Uint8Array(32), facts: () => {}, sign: () => {} };
    assert.throws(() => cardano({ ...setting, address: "0x00" }), { code: "bad-form" });
    const script = writeAddress(Uint8Array.of(0x70, ...new Uint8Array(28)));
    assert.throws(() => cardano({ ...setting, address: script }), { code: "bad-form", message: /a script holds this/ });
    assert.throws(() => cardano(setting)("cardano:mainnet"), { code: "bad-form", message: /not an account of/ });
    assert.throws(() => cardano(setting)("cardano:testnet"), { code: "bad-form", message: /no network of Cardano/ });
  });
});
