// Runs the checks against a build of this package where a page and a Worker run it: in Chrome, in Firefox, in WebKit and in
// workerd, the runtime of Cloudflare Workers. They are the checks that Node.js runs, but for those of the folder and of the
// README's samples, which need a disk. What the checks themselves ask of Node.js is given by checks/stand-ins.mjs; the package is
// given nothing. Each has to hold every check, and to find one that is made wrong. And each buys twice by its own network from
// the stand-in seller, for a stand-in network does not know what a runtime's own refuses.
//
//   CHROME=… FIREFOX=… WEBKIT=… WORKERD=… node runtimes.mjs
//
// Each variable names a program: Chrome or Chromium; Firefox; a WebKit that opens the address it is given without a
// window, as `pw_run.sh` of Playwright's build does; and workerd. What is run is dist/.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";
import { openSeller } from "./checks/seller.mjs";

const here = import.meta.dirname;
const PATIENCE = 120_000;
// The day as of which a Worker is run. From this one on it is lent a part of Node.js without asking, which Solana's library imports
// there. Nothing else does: in the browsers there is none of it.
const AS_OF = "2026-08-04";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".json": "application/json" };

const programs = Object.fromEntries(
  ["CHROME", "FIREFOX", "WEBKIT", "WORKERD"].map((name) => [name, process.env[name]]),
);
const unnamed = Object.keys(programs).filter((name) => !programs[name]);
assert.deepEqual(unnamed, [], "each of these names a program to run the checks in");

const FILES = [
  "algorand",
  "bad-seller",
  "buyer",
  "cardano",
  "hedera",
  "ledger",
  "payment-client",
  "solana",
  "standing",
  "stellar",
  "tempo",
  "xrpl",
].map((name) => join(here, "checks", `${name}.test.mjs`));

// What runs in each. The files are begun when they are asked for, since a Worker makes no key before it is.
const RUN = `import { describe, it, network, runAll } from ${JSON.stringify(join(here, "checks", "stand-ins.mjs"))};
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
async function byItsNetwork(origin) {
  const buyer = lcpBuyer({ fetch: network, signer: privateKeyToAccount(generatePrivateKey()), allowHttp: true });
  const sold = [];
  for (const [path, init] of [["/x402"], ["/mpp", { method: "POST", body: "one" }]]) {
    const { h } = await buyer.ask(origin + path, init);
    const { outcome, response } = await buyer.accept(h);
    sold.push(outcome + " " + (await response.text()));
  }
  return { sold, moved: (await buyer.ask(origin + "/moved")).reason };
}
export async function run(origin) {
  const own = await byItsNetwork(origin);
${FILES.map((file) => `  await import(${JSON.stringify(file)});`).join("\n")}
  describe("a check that is wrong", () => it("fails", () => { throw new Error("as it should"); }));
  return { results: await runAll(), own, where: globalThis.navigator?.userAgent, node: [typeof process, typeof Buffer].join() };
}
`;
const site = mkdtempSync(join(tmpdir(), "lcp-buyer-runtimes-"));
// The checks are given the package that is named, and the stand-ins for what they ask of Node.js. Whatever else asks for a part of
// Node.js stops the bundle.
const given = {
  name: "given",
  setup({ onResolve, onLoad }) {
    const checks = join(here, "checks/");
    onResolve({ filter: /^node:/ }, ({ importer }) =>
      importer.startsWith(checks) ? { path: join(checks, "stand-ins.mjs") } : undefined,
    );
    onResolve({ filter: /^@integraledger\/lcp-buyer$/ }, () => ({ path: join(here, "dist", "index.js") }));
    onResolve(
      { filter: /^@integraledger\/lcp-buyer\/(algorand|cardano|hedera|solana|stellar|tempo|xrpl)$/ },
      ({ path }) => ({
        path: join(here, "dist", `${path.split("/").at(-1)}.js`),
      }),
    );
    onResolve({ filter: /^\.\.\/dist\// }, ({ path }) => ({ path: join(here, path.slice("../".length)) }));
    onLoad({ filter: /\.mjs$/ }, ({ path }) =>
      path.startsWith(checks) && !path.endsWith("stand-ins.mjs")
        ? { contents: `import { Buffer } from "./stand-ins.mjs";\n${readFileSync(path, "utf8")}`, resolveDir: checks }
        : undefined,
    );
  },
};
// What Solana's library imports of Node.js, by the name that a Worker has it under.
const lent = {
  name: "lent",
  setup: ({ onResolve }) =>
    onResolve({ filter: /^[a-z_/]+$/ }, ({ path, importer }) =>
      importer.includes("/@solana/") && builtinModules.includes(path)
        ? { path: `node:${path}`, external: true }
        : undefined,
    ),
};
const bundled = (name, more, how) =>
  build({
    stdin: { contents: RUN + more, resolveDir: here },
    define: { "process.env.CHECK_LIMIT": "undefined" },
    plugins: [given],
    ...{ bundle: true, format: "esm", platform: "browser", outfile: join(site, name), logLevel: "error", ...how },
  });

/** Holds what a runtime said. `is` is what the runtime calls itself. */
function hold(name, is, moved, { results, own, where, node, threw }) {
  assert.equal(threw, undefined, `${name} threw`);
  assert.match(where, is, `the program that is named for ${name} is another`);
  assert.equal(node === "undefined,undefined", !name.startsWith("workerd"), `what ${name} has of Node.js: ${node}`);
  assert.deepEqual(own, { sold: Array(2).fill("bought the report\n"), moved }, `${name} buys by its own network`);
  assert.deepEqual(
    posted.splice(0),
    ["one", "one"],
    `${name} sends the body as it was, for the ask and with the payment`,
  );
  const wrong = results.pop();
  assert.match(wrong[1], /as it should/, `the check that is wrong is found in ${name}`);
  const faults = results.filter(([, why]) => why !== undefined).map((each) => each.join(": "));
  assert.deepEqual(faults, [], `every check holds in ${name}`);
  assert.ok(results.length > 150, `every check is run in ${name}: ${results.length}`);
  console.log(`${name}: ${results.length} checks hold, and the one that is wrong is found (${where})`);
}

/** What a program says once it is started. It is given so long to say it, and is then stopped with all that it started. */
async function saidBy(name, program, flags, said) {
  const child = spawn(program, flags, { detached: true, stdio: "ignore" });
  const failed = new Promise((_, fail) => child.once("error", fail));
  const silence = wait(PATIENCE, undefined, { ref: false }).then(() =>
    assert.fail(`${name} said nothing in ${PATIENCE / 1000} seconds`),
  );
  try {
    return await Promise.race([said, failed, silence]);
  } finally {
    try {
      process.kill(-child.pid, "SIGKILL");
    } catch {
      // It has ended by itself.
    }
  }
}

// A page is served the site, and sends back what it found.
let heard;
const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, "http://localhost");
  if (pathname === "/said") {
    const parts = [];
    request
      .on("data", (part) => parts.push(part))
      .on("end", () => {
        response.end();
        heard(JSON.parse(Buffer.concat(parts).toString("utf8")));
      });
    return;
  }
  try {
    const body = readFileSync(join(site, pathname));
    response.writeHead(200, { "content-type": TYPES[extname(pathname)] }).end(body);
  } catch {
    response.writeHead(404).end();
  }
});

// The stand-in seller at an address of its own, which allows the page what the README says that a seller has to.
const ALLOWS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "PAYMENT-SIGNATURE, Authorization, LCP-Payment-Signature, CONTROL-PROOF",
  "Access-Control-Expose-Headers":
    "PAYMENT-REQUIRED, WWW-Authenticate, PAYMENT-RESPONSE, Payment-Receipt, LCP-Outcome, Date",
};
const posted = [];
const shop = createServer((request, response) => {
  const { method, url, headers } = request;
  if (method === "OPTIONS") return response.writeHead(204, ALLOWS).end();
  if (url === "/moved") return response.writeHead(302, { ...ALLOWS, location: "/elsewhere" }).end();
  if (method === "POST") request.on("data", (part) => posted.push(part.toString()));
  const passed = ask(seller.url + url, { method, headers }, (answer) => {
    response.writeHead(answer.statusCode, { ...answer.headers, ...ALLOWS });
    answer.pipe(response);
  });
  request.pipe(passed);
});

async function inBrowser(name, is, program, flags) {
  const profile = mkdtempSync(join(site, "profile-"));
  const page = `${origin}/page.html`;
  const said = new Promise((done) => (heard = done));
  const moved = "the seller redirects, and a web page is not told where to";
  hold(name, is, moved, await saidBy(name, program, flags(profile, page), said));
}

async function inWorker() {
  const name = `workerd, as of ${AS_OF}`;
  const port = await new Promise((done) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address();
      probe.close(() => done(port));
    });
  });
  writeFileSync(
    join(site, "config.capnp"),
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (services = [(name = "it", worker = .it), (name = "internet", network = (allow = ["private"]))],
  sockets = [(name = "http", address = "127.0.0.1:${port}", http = (), service = "it")]);
const it :Workerd.Worker = (compatibilityDate = "${AS_OF}",
  modules = [(name = "worker.js", esModule = embed "worker.js")]);
`,
  );
  // It is asked again until it answers, or until it is stopped.
  const asked = new AbortController();
  const answer = async () => {
    while (!asked.signal.aborted) {
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: asked.signal }).catch(() => undefined);
      if (response !== undefined) return response.json();
      await wait(100);
    }
    return undefined;
  };
  try {
    hold(
      name,
      /^Cloudflare-Workers$/,
      "the seller answered 404",
      await saidBy(name, programs.WORKERD, ["serve", join(site, "config.capnp")], answer()),
    );
  } finally {
    asked.abort();
  }
}

await new Promise((done) => server.listen(0, "127.0.0.1", done));
await new Promise((done) => shop.listen(0, "127.0.0.1", done));
const [origin, address] = [server, shop].map((its) => `http://127.0.0.1:${its.address().port}`);
const seller = await openSeller({ sells: "on-ledger", address });
try {
  writeFileSync(
    join(site, "page.html"),
    `<!doctype html><meta charset="utf-8"><script type="module">
// The network's own, for the checks have one of theirs.
const send = globalThis.fetch;
let said;
try {
  const { run } = await import("./page.js");
  said = await run(${JSON.stringify(address)});
} catch (error) {
  said = { threw: String(error) };
}
await send("./said", { method: "POST", body: JSON.stringify(said) });
</script>
`,
  );
  const worker = `export default { fetch: async () => Response.json(await run(${JSON.stringify(address)}).catch((error) => ({ threw: String(error) }))) };
`;
  await Promise.all([
    bundled("page.js", ""),
    bundled("worker.js", worker, { conditions: ["workerd", "worker", "browser"], plugins: [given, lent] }),
  ]);
  const chrome = ["--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run"];
  await inBrowser("Chrome", /Chrome\//, programs.CHROME, (profile, page) => [
    ...chrome,
    `--user-data-dir=${profile}`,
    page,
  ]);
  await inBrowser("Firefox", /Firefox\//, programs.FIREFOX, (profile, page) => [
    "--headless",
    "--no-remote",
    "--profile",
    profile,
    page,
  ]);
  await inBrowser("WebKit", /^(?!.*Chrome\/).*AppleWebKit\//, programs.WEBKIT, (_, page) => ["--headless", page]);
  await inWorker();
} finally {
  seller.close();
  for (const its of [server, shop]) {
    its.close();
    its.closeAllConnections();
  }
  rmSync(site, { recursive: true, force: true });
}
