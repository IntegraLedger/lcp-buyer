// Records kept in a folder, and what a program does with them when it starts again.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { lcpBuyer, standing } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";
import { challengeFor, requestFor } from "@integraledger/lcp/pairings/mpp-charge-evm";
import {
  HEADERS,
  decodeChallengeHeader,
  encodeChallengeHeader,
  encodeCredentialHeader,
  encodeRequest,
  placeLegalContext,
} from "@integraledger/lcp/protocols/mpp";
import { readPaymentRequired } from "@integraledger/lcp/protocols/x402";
import { LIMIT, agreed, asks, cardRequest, is, isBought, lose, meet, say, sendings } from "./meet.mjs";
import { NETWORK, TOKEN } from "./seller.mjs";

async function folder(t) {
  const made = await mkdtemp(join(tmpdir(), "lcp-buyer-"));
  t.after(() => rm(made, { recursive: true }));
  return join(made, "purchases");
}

/** The README's start: what is saved is known again, and what is in hand is finished. */
async function startAgain(settings, path) {
  const { records } = await readFrom(path);
  const buyer = lcpBuyer({ ...settings, records });
  const told = [];
  for (const record of records) {
    if (standing(record).outcome === "still-working") told.push(await buyer.continue(record));
  }
  return { buyer, told };
}
/** What a folder holds of the one purchase in it: what was signed, and the word on it. */
async function heldIn(path) {
  const { records } = await readFrom(path);
  assert.equal(records.length, 1);
  return records[0].sent.map(({ does, unanswered, word }) => `${does}: ${unanswered ? "unanswered" : word}`);
}
const PAID = ["agrees: agreed", "pays-by-card: unanswered"];

describe("records in a folder", { concurrency: true, timeout: LIMIT }, () => {
  it("none yet, and what cannot be read beside what can", async (t) => {
    const path = await folder(t);
    assert.deepEqual(await readFrom(path), { records: [], unreadable: [] });
    const { h, seller, pay } = await agreed(t, { save: saveTo(path) });
    seller.plan = ["lost"];
    is(await pay(sendings(1)), "still-working", undefined, "may-have-moved");
    // A record of 0.1.0, one whose agreement was changed, and half a file. None of them stops the start.
    const whole = JSON.parse(await readFile(join(path, `${h}.json`), "utf8"));
    const bytes = Buffer.from("Another text\n").toString("base64");
    const others = {
      "0xaa.json": JSON.stringify({ version: 1, protocol: "x402", h: "0xaa", asked: {}, request: {}, payment: {} }),
      "0xbb.json": JSON.stringify({ ...whole, agreement: { ...whole.agreement, bytes } }),
      "0xcc.json": "{ half",
    };
    for (const [name, text] of Object.entries(others)) await writeFile(join(path, name), text);
    const { records, unreadable } = await readFrom(path);
    assert.deepEqual([records.map((one) => one.h), unreadable.sort()], [[h], Object.keys(others)]);
    assert.equal((await stat(join(path, `${h}.json`))).mode & 0o777, 0o600);
  });

  it("two writers at once: each writes, and the file is always whole", async (t) => {
    const path = await folder(t);
    const { seller, buyer } = await meet(t);
    // Two processes have each a `save` of their own.
    const [one, two] = [saveTo(path), saveTo(path)];
    const { record: short } = await buyer.ask(`${seller.url}/mpp`);
    const long = { ...short, padding: "x".repeat(200_000) };
    for (let i = 0; i < 50; i++) {
      await Promise.all([one(long), two(short)]);
      JSON.parse(await readFile(join(path, `${short.h}.offer.json`), "utf8"));
    }
  });

  it("a record that knows less, saved at the same moment: the one with the payment stays, in either order", async (t) => {
    const path = await folder(t);
    const { pay, saved } = await agreed(t);
    isBought(await pay());
    // The one that knows less is far larger, and so takes longer to write.
    const [less, more] = [{ ...saved[1], padding: "x".repeat(2_000_000) }, saved.at(-1)];
    for (let i = 0; i < 10; i++) {
      for (const both of [
        [less, more],
        [more, less],
      ]) {
        const save = saveTo(join(path, `${i}-${both[0] === less}`));
        await Promise.allSettled(both.map((one) => save(one)));
        assert.equal((await heldIn(join(path, `${i}-${both[0] === less}`))).length, 2);
      }
    }
  });

  it("agreed by x402, and the card's answer brings an offer by MPP: the record of it is read again, and it is still in hand", async (t) => {
    const path = await folder(t);
    const settings = { save: saveTo(path), wait: { total: 600, first: 0.02, most: 0.1 } };
    let isSlow = true;
    const answers = async ({ pays, byCard, go }) => {
      if (!pays) return undefined;
      if (!byCard) return (await go(), asks(cardRequest()));
      if (!isSlow) return say("settled", 200, "the report");
      // The seller's page names the same agreement in both protocols, whatever it is asked.
      const { hash, legalContextUrl } = readPaymentRequired(offer);
      const request = encodeRequest(requestFor({ ...terms, recipient: TOKEN }));
      const made = { ...challengeFor(hash, "charge", NETWORK, TOKEN), method: "evm", intent: "charge", request };
      return say(
        "still-working",
        402,
        {},
        { [HEADERS.challenge]: encodeChallengeHeader(placeLegalContext(made, hash, legalContextUrl)) },
      );
    };
    const terms = { amount: "10000", currency: TOKEN, network: NETWORK, decimals: 6, name: "USDC", version: "2" };
    const { seller, buyer, count } = await meet(t, { answers, ...settings });
    const { h, record } = await buyer.ask(`${seller.url}/x402`);
    const { offer } = record;
    const { prices } = await buyer.accept(h);
    is(await buyer.accept(h, { pays: prices[0].id, ...sendings(1) }), "still-working", undefined, "may-have-moved");
    const { records, unreadable } = await readFrom(path);
    assert.deepEqual([records.length, unreadable], [1, []]);
    const again = lcpBuyer({ ...settings, allowHttp: true, signer: {}, records });
    assert.deepEqual([again.record(h).sent.length, standing(records[0]).outcome], [2, "still-working"]);
    isSlow = false;
    isBought(await buyer.accept(h));
    assert.equal(count.card, 1);
  });

  for (const sells of ["on-ledger", "by-card"]) {
    it(`${sells}: a developer's notes on what was shown are no part of the record, and it is read again`, async (t) => {
      const path = await folder(t);
      const note = (price) => Object.assign(price, { isCheap: true, amount: Number(price.amount) });
      const choose = (prices) => note(prices[0]);
      const card = async (asked, { price }) => {
        note(price);
        const challenge = decodeChallengeHeader(asked.headers.get(HEADERS.challenge));
        return encodeCredentialHeader({ challenge, payload: { spt: "token" } });
      };
      let isLost = true;
      const answers = ({ pays, byCard }) => (isLost && pays && (byCard || sells === "on-ledger") ? lose() : undefined);
      const all = await meet(t, { seller: { sells }, answers, choose, card, save: saveTo(path) });
      const asked = await all.buyer.ask(`${all.seller.url}/mpp`);
      [asked.price, ...asked.prices].forEach(note);
      let pays;
      if (sells === "by-card") {
        const { prices } = await all.buyer.accept(asked.h);
        pays = prices[0].id;
        prices.forEach(note);
      }
      is(await all.buyer.accept(asked.h, { pays, ...sendings(1) }), "still-working", undefined, "may-have-moved");
      assert.deepEqual((await readFrom(path)).unreadable, []);
      isLost = false;
      const { told } = await startAgain({ ...all.settings, save: saveTo(path) }, path);
      isBought(told[0]);
    });
  }

  it("what a seller said is kept as it said it, and the record of it is read again", async (t) => {
    const path = await folder(t);
    for (const written of ["\\uffff", "\\ud800", "\\ufeff"]) {
      const answers = ({ pays }) =>
        pays
          ? new Response(`{"reason":"no ${written}"}`, { status: 402, headers: { "LCP-Outcome": "not-taken" } })
          : undefined;
      const { seller, buyer } = await meet(t, { seller: { sells: "on-ledger" }, answers, save: saveTo(path) });
      const { h } = await buyer.ask(`${seller.url}/x402`);
      const { reason, unsaved } = await buyer.accept(h);
      const { records, unreadable } = await readFrom(path);
      const kept = records.find((one) => one.h === h);
      assert.deepEqual([kept?.said.reason, unreadable, unsaved], [reason, [], undefined], written);
      assert.equal(reason, JSON.parse(`"no ${written}"`));
    }
  });

  for (const isOffered of [false, true]) {
    const from = isOffered ? "an offer that was saved for them" : "one offer";
    it(`workers that begin with ${from} at the same time, where one H is signed once: one act is sent`, async (t) => {
      const path = await folder(t);
      const { seller, buyer, settings } = await meet(t, { seller: { sells: "on-ledger", on: ["stand-in"] } });
      for (const protocol of ["x402", "mpp", "x402", "mpp"]) {
        const before = seller.acts.length;
        const { record, h } = await buyer.ask(`${seller.url}/${protocol}`);
        if (isOffered) {
          await saveTo(path)(record);
          assert.equal((await readFrom(path)).records.find((one) => one.h === h)?.sent.length, 0);
        }
        const workers = Array.from({ length: 5 }, () => lcpBuyer({ ...settings, save: saveTo(path) }));
        const told = await Promise.allSettled(workers.map((one) => one.accept(record)));
        assert.deepEqual(told.map(({ value, reason }) => value?.outcome ?? reason.code).sort(), [
          "bought",
          ...Array(4).fill("would-forget"),
        ]);
        assert.equal(seller.acts.length, before + 1);
        // What was signed stands in the place of the offer, and an offer is never written over it.
        const { records, unreadable } = await readFrom(path);
        assert.deepEqual([records.filter((one) => one.h === h).map(({ sent }) => sent.length), unreadable], [[1], []]);
        await assert.rejects(saveTo(path)(record), { code: "would-forget" });
      }
    });
  }

  it("a file that cannot be read is not written over", async (t) => {
    const path = await folder(t);
    const { h, saved, buyer, seller } = await agreed(t);
    await saveTo(path)(saved[0]);
    await writeFile(join(path, `${h}.json`), "{ half");
    await assert.rejects(saveTo(path)(saved[1]), { code: "would-forget" });
    assert.equal(await readFile(join(path, `${h}.json`), "utf8"), "{ half");
    const { h: other } = await buyer.ask(`${seller.url}/mpp`);
    assert.notEqual(other, h);
  });

  for (const look of ["accept", "continue"]) {
    it(`a worker pays and dies, and the process that agreed looks by \`${look}\`: the payment stays, and is finished`, async (t) => {
      const path = await folder(t);
      const { seller, buyer, h, pays, settings, count } = await agreed(t, { save: saveTo(path) });
      const [record] = (await readFrom(path)).records;
      seller.plan = ["lost"];
      is(
        await lcpBuyer(settings).accept(record, { pays, ...sendings(1) }),
        "still-working",
        undefined,
        "may-have-moved",
      );
      assert.deepEqual(await heldIn(path), PAID);
      await assert.rejects(buyer[look](h), { code: "would-forget" });
      assert.deepEqual(await heldIn(path), PAID);
      const { told } = await startAgain(settings, path);
      isBought(told[0]);
      assert.deepEqual([count.card, seller.charges], [1, 1]);
    });
  }

  for (const look of ["accept", "continue"]) {
    it(`the same, and the first process never had an answer to its own agreement, by \`${look}\``, async (t) => {
      const path = await folder(t);
      let lost = true;
      const answers = ({ pays }) => (lost && pays ? lose() : undefined);
      const { seller, buyer, settings, sent, count } = await meet(t, { save: saveTo(path), answers });
      const { h } = await buyer.ask(`${seller.url}/mpp`);
      is(await buyer.accept(h, sendings(1)), "still-working", undefined, "not-moved");
      lost = false;
      const worker = await startAgain(settings, path);
      is(worker.told[0], "agreed", "open", "not-moved");
      seller.plan = ["lost"];
      const pays = worker.told[0].prices[0].id;
      is(await worker.buyer.accept(h, { pays, ...sendings(1) }), "still-working", undefined, "may-have-moved");
      const before = sent.length;
      await assert.rejects(buyer[look](h), { code: "would-forget" });
      assert.deepEqual([sent.length, await heldIn(path)], [before, PAID]);
      isBought((await startAgain(settings, path)).told[0]);
      assert.deepEqual([count.card, seller.charges], [1, 1]);
    });
  }

  it("a job is delivered twice, and its first worker died: the second sends nothing, and the start finishes the first", async (t) => {
    const path = await folder(t);
    const { seller, buyer, h, pays, settings } = await agreed(t, { save: saveTo(path) });
    const job = JSON.stringify({ record: buyer.record(h), pays });
    const work = ({ record, pays }) => lcpBuyer(settings).accept(record, { pays, ...sendings(1) });
    seller.plan = ["lost"];
    is(await work(JSON.parse(job)), "still-working", undefined, "may-have-moved");
    await assert.rejects(work(JSON.parse(job)), { code: "would-forget" });
    assert.deepEqual([await heldIn(path), seller.cards.length], [PAID, 1]);
    const { told } = await startAgain(settings, path);
    isBought(told[0]);
    assert.equal(seller.charges, 1);
  });

  it("the record that is kept knows less, or as much: it is written over", async (t) => {
    const path = await folder(t);
    const { seller, buyer, h, pays, settings, saved } = await agreed(t);
    // The first only looks, many times. The other pays from the record of before.
    for (let i = 0; i < 3; i++) await buyer.accept(h);
    await saveTo(path)(saved.at(-1));
    const other = lcpBuyer({ ...settings, save: saveTo(path) });
    is(await other.accept(saved[1]), "agreed", "open", "not-moved");
    isBought(await other.accept(h, { pays }));
    assert.deepEqual(await heldIn(path), ["agrees: agreed", "pays-by-card: settled"]);
    // What was taken is never written over by a record that does not know it.
    await assert.rejects(saveTo(path)(saved.at(-1)), { code: "would-forget" });
    assert.equal(seller.charges, 1);
  });

  it("after a start, `ask` knows what is stopped and what is agreed, and H is enough", async (t) => {
    for (const state of ["stopped", "agreed"]) {
      const path = await folder(t);
      const { seller, h, pay, settings, sent } = await agreed(t, {
        save: saveTo(path),
        answers: ({ byCard }) => (byCard && state === "stopped" ? say("stopped", 500) : undefined),
      });
      const paid = state === "stopped" ? await pay() : undefined;
      if (paid) is(paid, "stopped", undefined, "may-have-moved");
      const before = sent.length;
      const { buyer, told } = await startAgain(settings, path);
      assert.deepEqual([told, sent.length], [[], before]);
      const { unfinished } = await buyer.ask(`${seller.url}/mpp`);
      const money = state === "stopped" ? "may-have-moved" : "not-moved";
      assert.deepEqual(unfinished, [{ h, outcome: state, money, ...(paid && { until: paid.until }) }]);
      assert.equal((await buyer.accept(h)).outcome, state);
    }
  });

  it("at the start again: what was refused is left, what is done is left, and what is in hand is finished", async (t) => {
    const path = await folder(t);
    const by = (options) => agreed(t, { save: saveTo(path), ...options });
    const [refused, done, lost, left] = [await by(), await by(), await by(), await by()];
    refused.seller.plan = ["refused"];
    is(await refused.pay(), "payment-not-accepted", "open", "not-taken");
    isBought(await done.pay());
    lost.seller.plan = ["lost"];
    is(await lost.pay(sendings(1)), "still-working", undefined, "may-have-moved");
    const poor = await meet(t, { save: saveTo(path), seller: { sells: "on-ledger", funded: false } });
    const { h } = await poor.buyer.ask(`${poor.seller.url}/x402`);
    is(await poor.buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    poor.seller.funded = true;

    assert.equal((await readFrom(path)).records.length, 5);
    const { told } = await startAgain(lost.settings, path);
    assert.equal(told.length, 1);
    isBought(told[0]);
    assert.equal(told[0].h, lost.h);
    const charges = [refused, done, lost, left].map(({ seller }) => [seller.charges, seller.cards.length]);
    assert.deepEqual(charges, [
      [0, 1],
      [1, 1],
      [1, 2],
      [0, 0],
    ]);
    assert.equal(poor.seller.ledger.size, 0);
    assert.deepEqual((await startAgain(lost.settings, path)).told, []);
  });
});
