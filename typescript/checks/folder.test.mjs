// Records kept in a folder, and what a program does with them when it starts again.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { lcpBuyer, standing } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";
import { SHORT, agreed, is, isBought, meet } from "./meet.mjs";

async function folder(t) {
  const made = await mkdtemp(join(tmpdir(), "lcp-buyer-"));
  t.after(() => rm(made, { recursive: true }));
  return join(made, "purchases");
}

describe("records in a folder", { concurrency: true }, () => {
  it("none yet, and one that cannot be read beside one that can", async (t) => {
    const path = await folder(t);
    assert.deepEqual(await readFrom(path), { records: [], unreadable: [] });
    await saveTo(path)({ h: "0xaa" });
    await writeFile(join(path, "0xbb.json"), "{ half");
    assert.deepEqual(await readFrom(path), { records: [{ h: "0xaa" }], unreadable: ["0xbb.json"] });
    assert.equal((await stat(join(path, "0xaa.json"))).mode & 0o777, 0o600);
  });

  it("two writers at once: each writes, and the file is always whole", async (t) => {
    const path = await folder(t);
    const save = saveTo(path);
    const [long, short] = [
      { h: "0xaa", pad: "x".repeat(200_000) },
      { h: "0xaa", pad: "y" },
    ];
    for (let i = 0; i < 50; i++) {
      await Promise.all([save(long), save(short)]);
      JSON.parse(await readFile(join(path, "0xaa.json"), "utf8"));
    }
  });

  /** The README's loop at a program's start. */
  async function startAgain(settings, path) {
    const buyer = lcpBuyer(settings);
    const told = [];
    for (const record of (await readFrom(path)).records) {
      if (standing(record).outcome === "still-working") told.push(await buyer.continue(record));
    }
    return told;
  }

  it("at the start again: what was refused is left, what is done is left, and what is in hand is finished", async (t) => {
    const path = await folder(t);
    const by = (options) => agreed(t, { save: saveTo(path), ...options });
    const [refused, done, lost, left] = [await by(), await by(), await by(), await by()];
    refused.seller.plan = ["refused"];
    is(await refused.pay(), "payment-not-accepted", "open", "not-taken");
    isBought(await done.pay());
    lost.seller.plan = ["lost"];
    is(await lost.pay({ wait: SHORT }), "still-working", undefined, "may-have-moved");
    const poor = await meet(t, { save: saveTo(path), seller: { sells: "on-ledger", funded: false } });
    const { h } = await poor.buyer.ask(`${poor.seller.url}/x402`);
    is(await poor.buyer.accept(h), "payment-not-accepted", "open", "not-taken");
    poor.seller.funded = true;

    assert.equal((await readFrom(path)).records.length, 5);
    const told = await startAgain(lost.settings, path);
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
    assert.deepEqual(await startAgain(lost.settings, path), []);
  });
});
