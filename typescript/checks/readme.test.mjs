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
import { build } from "esbuild";
import { generateSeed } from "ripple-keypairs";
import { generatePrivateKey } from "viem/accounts";
import { ed25519 } from "@noble/curves/ed25519";
import { secp256k1 } from "@noble/curves/secp256k1";
import { blake2b } from "@noble/hashes/blake2";
import { addressOf } from "@integraledger/lcp/rails/algorand";
import { writeAddress } from "@integraledger/lcp/rails/cardano";
import { keys } from "./ledgers.mjs";
import { Keypair } from "@stellar/stellar-sdk";
import { LIMIT } from "./meet.mjs";
import { openSeller } from "./seller.mjs";

const run = promisify(execFile);
const own = fileURLToPath(new URL("..", import.meta.url));
const SAMPLES = [
  "on-ledger",
  "by-card",
  "for-an-ai",
  "after-a-crash",
  "hedera",
  "tempo",
  "stellar",
  "xrpl",
  "algorand",
  "solana",
  "cardano",
];
const BLOCKHASH = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU";
let folder;

/** Runs a sample in a folder, with lines of ours after it. `https://seller.example` is the seller, and /token makes a token. */
async function runSample(name, seller, more = "") {
  const text = await readFile(join(folder, `${name}.ts`), "utf8");
  const file = join(folder, `run-${randomUUID()}.ts`);
  await writeFile(file, `import "./addresses.mjs";\n${text}\n${more}`);
  const env = { ...process.env, BUYER_KEY: seller.key, SELLER: seller.url, ...seller.env };
  const { stdout } = await run(process.execPath, [file], { cwd: seller.folder, env });
  return stdout;
}

async function meet(t, sells, more) {
  const seller = await openSeller({ sells, ...more, address: "https://seller.example" });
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
  if (host === "soroban-testnet.stellar.org") {
    const { id, method } = JSON.parse(init.body);
    if (method !== "getLatestLedger") throw new Error("the sample asks for " + method);
    return Response.json({ jsonrpc: "2.0", id, result: { sequence: 5000 } });
  }
  if (host === "s.altnet.rippletest.net:51234") {
    const { method, params } = JSON.parse(init.body);
    if (method !== "account_info" || !params[0].account.startsWith("r")) throw new Error("the sample asks otherwise");
    return Response.json({ result: { account_data: { Sequence: 41 }, ledger_current_index: 5000 } });
  }
  if (host === "testnet-api.algonode.cloud") return Response.json({ "last-round": 5000, "min-fee": 1000 });
  if (host === "api.devnet.solana.com") {
    const { id, method } = JSON.parse(init.body);
    const values = { getLatestBlockhash: { blockhash: ${JSON.stringify(BLOCKHASH)} }, getTokenSupply: { decimals: 6 } };
    return Response.json({ jsonrpc: "2.0", id, result: { value: values[method] } });
  }
  if (host === "preprod.koios.rest") {
    if (pathname.endsWith("/epoch_params"))
      return Response.json([{ min_fee_a: 44, min_fee_b: 155381, coins_per_utxo_size: "43" }]);
    const plain = { tx_hash: "0e".repeat(32), value: "9000000", datum_hash: null, inline_datum: null, reference_script: null };
    const token = { policy_id: "aa".repeat(28), asset_name: null, quantity: "7" };
    return Response.json([
      { ...plain, tx_index: 0, value: "99000000", datum_hash: "0f".repeat(32), asset_list: [] },
      { ...plain, tx_index: 1, asset_list: [token] },
    ]);
  }
  if (host === "your-server.example") return Response.json({ token: "spt_1" });
  if (host !== "seller.example") throw new Error("no such address here: " + url);
  const answer = await real(process.env.SELLER + (pathname === "/report" ? (process.env.AT ?? "/mpp") : pathname), init);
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

  it("the table of ledgers has every entry, what it needs beside it, and what it adds to a bundle", async () => {
    const { exports, peerDependencies } = JSON.parse(await readFile(join(own, "package.json"), "utf8"));
    const readme = await readFile(join(own, "README.md"), "utf8");
    const rows = [
      ...readme.matchAll(
        /^\| ([^|]+) \| [^|]+ \| `@integraledger\/lcp-buyer\/(\w+)` \| ([^|]+) \| ([\d.]+) (KB|MB) more/gm,
      ),
    ];
    const names = Object.keys(exports).filter((name) => ![".", "./folder"].includes(name));
    assert.deepEqual(rows.map(([, , entry]) => `./${entry}`).sort(), names.sort());
    const beside = rows.flatMap(([, , , needs]) => [...needs.matchAll(/`([^`]+)`/g)].map(([, name]) => name));
    assert.deepEqual(
      beside.sort(),
      Object.keys(peerDependencies)
        .filter((name) => name !== "viem")
        .sort(),
    );
    const sizeOf = async (more) => {
      const contents = `export { lcpBuyer } from "./dist/index.js";${more}`;
      const how = { bundle: true, minify: true, format: "esm", platform: "browser", write: false };
      const { outputFiles } = await build({ stdin: { contents, resolveDir: own }, ...how });
      return outputFiles[0].contents.length / 1000;
    };
    const alone = await sizeOf("");
    for (const [, , entry, , said, unit] of rows) {
      const adds = (await sizeOf(`export { ${entry} } from "./dist/${entry}.js";`)) - alone;
      const about = Number(said) * (unit === "MB" ? 1000 : 1);
      assert.ok(
        Math.abs(adds - about) <= Math.max(2, about * 0.05),
        `${entry} adds ${adds} KB, and the page says ${about}`,
      );
    }
  });

  it("the first buys on the ledger, and says what happened when it does not", async (t) => {
    const seller = await meet(t, "on-ledger");
    assert.match(await runSample("on-ledger", seller), /One report[^]*0\.01 USDC\nthe report/);
    seller.funded = false;
    assert.match(await runSample("on-ledger", seller), /payment-not-accepted The offer is still open/);
    const byCard = await meet(t, "by-card");
    assert.match(await runSample("on-ledger", byCard), /agreed The agreement is made, and binds the buyer/);
  });

  it("the one on Hedera buys there, and says what happened when it does not", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["hedera"] });
    const secret = secp256k1.utils.randomPrivateKey();
    const account = "0.0.5005";
    keys.set(account, { kind: "ecdsaSecp256k1", publicKey: secp256k1.getPublicKey(secret, true) });
    seller.env = { AT: "/x402", HEDERA_KEY: Buffer.from(secret).toString("hex"), HEDERA_ACCOUNT: account };
    assert.match(await runSample("hedera", seller), /One report[^]* 10000 0\.0\.0\nthe report/);
    assert.deepEqual([seller.acts.length, seller.acts[0].signer], [1, account]);
    seller.funded = false;
    assert.match(await runSample("hedera", seller), /payment-not-accepted The offer is still open/);
  });

  it("the one on Tempo buys there, and says what happened when it does not", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["tempo"] });
    seller.env = { TEMPO_KEY: seller.key };
    assert.match(
      await runSample("tempo", seller),
      /One report[^]* 10000 0x20c0000000000000000000000000000000000000\nthe report/,
    );
    assert.equal(seller.acts.length, 1);
    seller.funded = false;
    assert.match(await runSample("tempo", seller), /payment-not-accepted The offer is still open/);
  });

  it("the one on Stellar asks a node for the present ledger, and buys there", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["stellar"] });
    seller.env = { AT: "/x402", STELLAR_SECRET: Keypair.random().secret() };
    assert.match(await runSample("stellar", seller), /One report[^]* 10000 CBIELTK6[A-Z0-9]+\nthe report/);
    assert.deepEqual([seller.acts.length, seller.acts[0].act.lastLedger], [1, 5012]);
    seller.funded = false;
    assert.match(await runSample("stellar", seller), /payment-not-accepted The offer is still open/);
  });

  it("the one on the XRP Ledger asks a node for the account's number, and buys there", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["xrpl"] });
    seller.env = { AT: "/x402", XRPL_SEED: generateSeed() };
    assert.match(await runSample("xrpl", seller), /One report[^]* 10000 XRP\nthe report/);
    const [{ act }] = seller.acts;
    assert.deepEqual([seller.acts.length, act.number, act.lastLedger, act.fee], [1, 41, 5012, 12n]);
    // Another account: the number of this one is used up.
    seller.env.XRPL_SEED = generateSeed();
    seller.funded = false;
    assert.match(await runSample("xrpl", seller), /payment-not-accepted The offer is still open/);
  });

  it("the one on Algorand asks a node for the present round, and buys there", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["algorand"] });
    const secret = ed25519.utils.randomPrivateKey();
    const address = addressOf(ed25519.getPublicKey(secret));
    seller.env = { AT: "/x402", ALGORAND_KEY: Buffer.from(secret).toString("hex"), ALGORAND_ACCOUNT: address };
    assert.match(await runSample("algorand", seller), /One report[^]* 10000 10458941\nthe report/);
    const [{ act, signer }] = seller.acts;
    assert.deepEqual([seller.acts.length, signer, act.lastRound, act.feePayer.fee], [1, address, 5020, 2000n]);
    seller.funded = false;
    assert.match(await runSample("algorand", seller), /payment-not-accepted The offer is still open/);
  });

  it("the one on Solana asks a node for the blockhash and the token's decimals, and buys there by both protocols", async (t) => {
    const secret = ed25519.utils.randomPrivateKey();
    const key = [...secret, ...ed25519.getPublicKey(secret)];
    for (const AT of ["/x402", "/mpp"]) {
      const seller = await meet(t, "on-ledger", { on: ["solana"] });
      seller.env = { AT, SOLANA_KEY: JSON.stringify(key) };
      assert.match(
        await runSample("solana", seller),
        /One report[^]* 10000 4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU\nthe report/,
      );
      const [{ act }] = seller.acts;
      assert.deepEqual([seller.acts.length, act.lifetime, act.decimals], [1, BLOCKHASH, 6]);
      seller.funded = false;
      assert.match(await runSample("solana", seller), /payment-not-accepted The offer is still open/);
    }
  });

  it("the one on Cardano asks an indexer what the account holds, and buys there", async (t) => {
    const seller = await meet(t, "on-ledger", { on: ["cardano"] });
    const secret = ed25519.utils.randomPrivateKey();
    const address = writeAddress(Uint8Array.of(0x60, ...blake2b(ed25519.getPublicKey(secret), { dkLen: 28 })));
    seller.env = { AT: "/x402", CARDANO_KEY: Buffer.from(secret).toString("hex"), CARDANO_ACCOUNT: address };
    assert.match(await runSample("cardano", seller), /One report[^]* 10000 lovelace\nthe report/);
    const [{ act }] = seller.acts;
    // The output with a datum is left alone, and the token comes back.
    assert.deepEqual([seller.acts.length, act.inputs], [1, [`${"0e".repeat(32)}#1`]]);
    assert.equal(act.outputs[1].holds[`${"aa".repeat(28)}.`], 7n);
    seller.funded = false;
    assert.match(await runSample("cardano", seller), /payment-not-accepted The offer is still open/);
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

  it("the tools, against a seller with one agreement for two things: whoever asked for the second buys nothing of the first", async (t) => {
    const seller = await meet(t, "on-ledger", { isOneSale: true });
    seller.units = "900000";
    const loop = `const read = async (told: Promise<unknown>) => JSON.parse(JSON.stringify(await told));
const first = await read(tools.ask("https://seller.example/x402"));
const second = await read(tools.ask("https://seller.example/report"));
console.log(JSON.stringify([first.outcome, second, await tools.accept(second.h ?? "none")]));`;
    const [first, second, accepted] = JSON.parse(await runSample("for-an-ai", seller, loop));
    assert.deepEqual([first, second.outcome, second.h], ["agreement-offered", "agreement-unavailable", undefined]);
    assert.deepEqual([accepted.outcome, seller.ledger.size], ["not-allowed", 0]);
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
