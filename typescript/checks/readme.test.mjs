// The README's samples, as they are printed: each compiles in strict TypeScript, and each runs against the stand-in seller. Its
// addresses are answered here, and nothing in a sample is changed.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { generatePrivateKey } from "viem/accounts";
import { LIMIT } from "./meet.mjs";
import { openSeller } from "./seller.mjs";

const run = promisify(execFile);
const own = fileURLToPath(new URL("..", import.meta.url));
const SAMPLES = ["on-ledger", "by-card", "for-an-ai", "after-a-crash"];
let folder;

/** Runs a sample in a folder, with lines of ours after it. `https://seller.example` is the seller, and /token makes a token. */
async function runSample(name, seller, more = "") {
  const text = await readFile(join(folder, `${name}.ts`), "utf8");
  const file = join(folder, `run-${randomUUID()}.ts`);
  await writeFile(file, `import "./addresses.mjs";\n${text}\n${more}`);
  const env = { ...process.env, BUYER_KEY: seller.key, SELLER: seller.url };
  const { stdout } = await run(process.execPath, [file], { cwd: seller.folder, env });
  return stdout;
}

async function meet(t, sells) {
  const seller = await openSeller({ sells, address: "https://seller.example" });
  t.after(seller.close);
  return Object.assign(seller, { key: generatePrivateKey(), folder: await mkdtemp(join(folder, "cwd-")) });
}

describe("the README's samples", { concurrency: true, timeout: LIMIT }, () => {
  before(async () => {
    // Inside the package, so that a sample finds it by its name.
    folder = await mkdtemp(join(own, ".readme-"));
    const readme = await readFile(join(own, "README.md"), "utf8");
    const samples = [...readme.matchAll(/```ts\n([\s\S]*?)```/g)].map(([, text]) => text);
    assert.equal(samples.length, SAMPLES.length);
    await Promise.all(samples.map((text, i) => writeFile(join(folder, `${SAMPLES[i]}.ts`), text)));
    await writeFile(
      join(folder, "addresses.mjs"),
      `const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const { host, pathname } = new URL(url);
  if (host === "your-server.example") return Response.json({ token: "spt_1" });
  if (host !== "seller.example") throw new Error("no such address here: " + url);
  const answer = await real(process.env.SELLER + (pathname === "/report" ? "/mpp" : pathname), init);
  return Object.defineProperty(answer, "url", { value: String(url) });
};
// The samples wait ten seconds for goods. Here that is a fifth of one.
const later = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...more) => later(run, ms === 10_000 ? 200 : ms, ...more);
`,
    );
  });
  after(() => rm(folder, { recursive: true }));

  it("each compiles in strict TypeScript", async () => {
    const options = [
      "--ignoreConfig",
      "--noEmit",
      "--strict",
      "--skipLibCheck",
      "--module",
      "NodeNext",
      "--target",
      "ES2024",
      "--types",
      "node",
    ];
    const files = SAMPLES.map((name) => join(folder, `${name}.ts`));
    await run(join(own, "node_modules/.bin/tsc"), [...options, ...files], { cwd: folder }).catch(({ stdout }) => {
      assert.fail(stdout);
    });
  });

  it("the first buys on the ledger, and says what happened when it does not", async (t) => {
    const seller = await meet(t, "on-ledger");
    assert.match(await runSample("on-ledger", seller), /One report[^]*0\.01 USDC\nthe report/);
    seller.funded = false;
    assert.match(await runSample("on-ledger", seller), /payment-not-accepted The offer is still open/);
    const byCard = await meet(t, "by-card");
    assert.match(await runSample("on-ledger", byCard), /agreed The agreement is made, and binds the buyer/);
  });

  it("the second buys by card, up to its limit", async (t) => {
    const seller = await meet(t, "by-card");
    assert.match(await runSample("by-card", seller), /the report/);
    assert.equal(seller.charges, 1);
    seller.cents = "50000";
    assert.match(await runSample("by-card", seller), /agreed The agreement is made/);
    assert.equal(seller.charges, 1);
  });

  it("the tools give an AI the agreement and the goods, and nothing private", async (t) => {
    const seller = await meet(t, "on-ledger");
    const loop = `const text = async (told: Promise<unknown>) => JSON.stringify(await told);
const asked = await text(tools.ask("https://seller.example/report"));
const { h } = JSON.parse(asked);
console.log(asked + "\\n" + (await text(tools.accept(h))) + "\\n" + (await text(tools.continue(h))) + "\\n" + instructions);`;
    const [asked, accepted, continued, ...instructions] = (await runSample("for-an-ai", seller, loop)).split("\n");
    assert.match(JSON.parse(asked).agreement, /One report/);
    assert.equal(JSON.parse(asked).record, undefined);
    for (const told of [accepted, continued]) {
      assert.deepEqual([JSON.parse(told).outcome, JSON.parse(told).response], ["bought", "the report\n"]);
    }
    assert.match(instructions.join("\n"), /Accepting signs the agreement named by its H/);
  });

  it("the tools hold the limit in code, and tell of a seller that is not there", async (t) => {
    const seller = await meet(t, "on-ledger");
    seller.units = "5000001";
    const loop = `const { h } = JSON.parse(JSON.stringify(await tools.ask("https://seller.example/report")));
console.log(JSON.stringify([await tools.accept(h), await tools.ask("https://nobody.example/report")]));`;
    const [dear, nobody] = JSON.parse(await runSample("for-an-ai", seller, loop));
    assert.deepEqual([dear.outcome, seller.ledger.size], ["not-allowed", 0]);
    assert.match(`${nobody.outcome} ${nobody.next}`, /^failed This call paid nothing: no such address here/);
  });

  for (const goods of ["cut", "endless"]) {
    it(`the tools tell an AI that it has bought where the goods are ${goods}, and collect them`, async (t) => {
      const seller = await meet(t, "on-ledger");
      seller.goods = goods;
      const loop = `const { h } = JSON.parse(JSON.stringify(await tools.ask("https://seller.example/report")));
console.log(JSON.stringify([await tools.accept(h), await tools.continue(h)]));
process.exit();`;
      const [accepted, continued] = JSON.parse(await runSample("for-an-ai", seller, loop));
      assert.deepEqual([accepted.outcome, accepted.money, accepted.response], ["bought", "moved", undefined]);
      assert.match(accepted.next, /did not arrive whole: .*Continue this purchase to collect the goods/);
      assert.deepEqual([continued.outcome, continued.response, seller.ledger.size], ["bought", "the report\n", 1]);
    });
  }

  it("the tools keep the warning where a refusal's own words break off", async (t) => {
    const seller = await meet(t, "on-ledger");
    seller.refuses = "cut";
    const loop = `const { h } = JSON.parse(JSON.stringify(await tools.ask("https://seller.example/report")));
console.log(JSON.stringify(await tools.accept(h)));
process.exit();`;
    const told = JSON.parse(await runSample("for-an-ai", seller, loop));
    assert.deepEqual([told.outcome, told.offer, told.money], ["seller-declined", "open", "not-taken"]);
    assert.match(told.next, /can pay twice\. The seller's answer did not arrive whole: /);
  });

  it("the last collects what was paid for and never stored, once", async (t) => {
    const seller = await meet(t, "on-ledger");
    assert.match(await runSample("on-ledger", seller), /the report/);
    assert.match(await runSample("after-a-crash", seller), /^0x[0-9a-f]{64} bought The purchase is done/);
    const [goods] = (await readdir(seller.folder)).filter((name) => name.endsWith(".goods"));
    assert.equal(await readFile(join(seller.folder, goods), "utf8"), "the report\n");
    assert.deepEqual([await runSample("after-a-crash", seller), seller.ledger.size], ["", 1]);
  });

  it("the last finishes what is in hand when the program starts again", async (t) => {
    const seller = await meet(t, "by-card");
    assert.equal(await runSample("after-a-crash", seller), "");
    seller.plan = ["lost"];
    // The program that buys by card, which ends where the card's answer is lost.
    const cut = `import "./addresses.mjs";
const sending = globalThis.fetch;
globalThis.fetch = (url, init) => sending(url, init).catch(() => process.exit(0));
await import("./by-card.ts");
`;
    await writeFile(join(folder, "cut.mjs"), cut);
    const env = { ...process.env, BUYER_KEY: seller.key, SELLER: seller.url };
    await run(process.execPath, [join(folder, "cut.mjs")], { cwd: seller.folder, env });
    assert.equal(seller.charges, 1);
    assert.match(await runSample("after-a-crash", seller), /^0x[0-9a-f]{64} bought The purchase is done/);
    assert.equal(await runSample("after-a-crash", seller), "");
    assert.equal(seller.charges, 1);
  });

  it("the example buys by card, up to its limit, and collects again", async (t) => {
    const seller = await meet(t, "by-card");
    await writeFile(join(seller.folder, "buyer.key"), seller.key);
    const buy = async (more) => {
      const env = { ...process.env, SELLER: seller.url, BUYER_KEY_FILE: "buyer.key", ...more };
      const args = ["--import", join(folder, "addresses.mjs"), join(own, "example/buy.mjs")];
      return (await run(process.execPath, args, { cwd: seller.folder, env })).stdout;
    };
    const asking = { BUY_URL: "https://seller.example/report", ACCEPT: "yes" };
    const paying = { ...asking, CARD: "pm_card", TOKEN_URL: "https://your-server.example/token" };
    assert.match(await buy({ ...asking, ACCEPT: "" }), /"agreement-offered"[^]*One report/);
    assert.match(await buy(asking), /"agreed"/);
    assert.match(await buy({ ...paying, PAY_UP_TO: "499" }), /"agreed"/);
    assert.match(await buy(paying), /"agreed"/);
    assert.equal(seller.charges, 0);
    const bought = await buy({ ...paying, PAY_UP_TO: "500" });
    assert.match(bought, /"bought"[^]*the report/);
    const [, h] = /"h": "(0x[0-9a-f]{64})"/.exec(bought);
    assert.match(await buy({ CONTINUE: h }), /"bought"[^]*the report/);
    assert.equal(seller.charges, 1);
  });
});
