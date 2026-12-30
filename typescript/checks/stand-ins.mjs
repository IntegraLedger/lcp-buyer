// What the checks ask of Node.js, for a page and a Worker, which have none of it: runtimes.mjs gives them this in its place. The
// package itself is given nothing of it. The stand-in seller's server is reached by a `fetch` of its own, with no network.
const same = (one, other) => {
  if (Object.is(one, other)) return true;
  if (typeof one !== "object" || typeof other !== "object" || one === null || other === null) return false;
  if (Array.isArray(one) !== Array.isArray(other)) return false;
  const [names, others] = [Object.keys(one), Object.keys(other)];
  return (
    names.length === others.length && names.every((name) => Object.hasOwn(other, name) && same(one[name], other[name]))
  );
};
const shown = (value) => {
  try {
    return JSON.stringify(value, (_, v) => (typeof v === "bigint" ? `${v}n` : v))?.slice(0, 300) ?? String(value);
  } catch {
    return String(value);
  }
};
const fail = (message) => {
  throw message instanceof Error ? message : new Error(message ?? "it failed");
};
const isAs = (error, expected) => {
  if (expected instanceof RegExp) return expected.test(String(error));
  if (typeof expected === "function") return expected(error) === true;
  return Object.entries(expected ?? {}).every(([name, value]) =>
    value instanceof RegExp ? value.test(error[name]) : same(error[name], value),
  );
};
const assert = (value, message) => value || fail(message ?? "it is not so");
export default Object.assign(assert, {
  fail,
  ok: assert,
  equal: (one, other, message) => Object.is(one, other) || fail(message ?? `${shown(one)} is not ${shown(other)}`),
  notEqual: (one, other, message) => !Object.is(one, other) || fail(message ?? `both are ${shown(one)}`),
  deepEqual: (one, other, message) => same(one, other) || fail(message ?? `${shown(one)} is not ${shown(other)}`),
  match: (text, pattern) =>
    (typeof text === "string" && pattern.test(text)) || fail(`${shown(text)} is not ${pattern}`),
  doesNotMatch: (text, pattern) => !pattern.test(text) || fail(`${shown(text)} is ${pattern}`),
  throws: (run, expected) => {
    let threw;
    try {
      run();
    } catch (error) {
      threw = { error };
    }
    if (threw === undefined) fail("Missing expected exception");
    if (!isAs(threw.error, expected)) fail(`it threw another error: ${threw.error}`);
  },
  rejects: async (promise, expected) => {
    const threw = await promise.then(
      () => undefined,
      (error) => ({ error }),
    );
    if (threw === undefined) fail("Missing expected rejection");
    if (!isAs(threw.error, expected)) fail(`it threw another error: ${threw.error}`);
  },
});

const suites = [];
export const describe = (name, ...more) => {
  suites.push({ name, checks: [] });
  more.at(-1)();
};
export const it = (name, check) => void suites.at(-1).checks.push({ name, check });
/** Runs every check, those of one suite at once: each by its name, and why it failed, if it did. */
/** How long the checks of a suite can take together, in milliseconds. One that never ends is named then. */
const LIMIT = 90_000;
export async function runAll() {
  const results = [];
  for (const { name: suite, checks } of suites) {
    const pending = new Set(checks.map(({ name }) => name));
    const done = checks.map(async ({ name, check }) => {
      const after = [];
      try {
        await check({ after: (what) => after.push(what) });
        return [`${suite}: ${name}`];
      } catch (error) {
        return [`${suite}: ${name}`, `${error} ${error?.stack ?? ""}`.slice(0, 600)];
      } finally {
        for (const what of after) await what();
        pending.delete(name);
      }
    });
    const late = new Promise((_, reject) => {
      setTimeout(() => reject(new Error(`${suite}: these never ended: ${[...pending].join("; ")}`)), LIMIT);
    });
    results.push(...(await Promise.race([Promise.all(done), late])));
  }
  return results;
}

const text = new TextEncoder();
const decoded = (value, encoding) => {
  if (encoding !== "base64" && encoding !== "base64url") return text.encode(value);
  const letters = value.replaceAll("-", "+").replaceAll("_", "/").replace(/=+$/, "");
  return Uint8Array.from(atob(letters), (letter) => letter.charCodeAt(0));
};
export class Buffer extends Uint8Array {
  static alloc(length) {
    return new Buffer(length);
  }
  static from(value, encoding) {
    const bytes = typeof value === "string" ? decoded(value, encoding) : value;
    const made = new Buffer(bytes.length);
    made.set(bytes);
    return made;
  }
  static concat(parts) {
    const made = new Buffer(parts.reduce((length, part) => length + part.length, 0));
    parts.reduce((at, part) => (made.set(part, at), at + part.length), 0);
    return made;
  }
  toString(encoding) {
    if (encoding !== "base64" && encoding !== "base64url") return new TextDecoder().decode(this);
    const written = btoa(Array.from(this, (byte) => String.fromCharCode(byte)).join(""));
    return encoding === "base64" ? written : written.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
  }
}

export const randomUUID = () => crypto.randomUUID();
export const once = async () => {};
globalThis.setImmediate ??= (run) => setTimeout(run, 0);

// Not every browser that is in use can read a stream by `for await`: here none can.
delete ReadableStream.prototype[Symbol.asyncIterator];

/** The runtime's own `fetch`, which goes by the network. */
export const network = globalThis.fetch;
const servers = new Map();
export const createServer = (handler) => {
  const open = new Set();
  const port = 1024 + servers.size;
  const server = {
    open,
    handler,
    listen: () => (servers.set(port, server), server),
    address: () => ({ port }),
    close: () => {},
    closeAllConnections: () => [...open].forEach((response) => response.destroy()),
  };
  return server;
};
globalThis.fetch = (url, init = {}) =>
  new Promise((resolve, reject) => {
    // What the runtime's own would refuse is refused here too.
    const { method, headers } = new Request(url, init);
    const { signal } = init;
    const { hostname, port, pathname, search } = new URL(url);
    const server = hostname === "127.0.0.1" ? servers.get(Number(port)) : undefined;
    if (server === undefined) throw new TypeError(`fetch failed: nothing is at ${url}`);
    signal?.throwIfAborted();
    let body;
    let isBegun = false;
    let isOver = false;
    const closing = [];
    const over = (how) => {
      if (isOver) return;
      isOver = true;
      how();
      server.open.delete(response);
      closing.forEach((run) => run());
    };
    const stream = new ReadableStream({ start: (it) => void (body = it), cancel: () => over(() => {}) });
    const broken = (error) => over(() => (isBegun ? body.error(error) : reject(error)));
    const response = {
      status: 200,
      headers: { Date: new Date().toUTCString() },
      writeHead(status, more = {}) {
        this.status = status;
        Object.assign(this.headers, more);
        return this;
      },
      write(part) {
        if (isOver) return;
        if (!isBegun) {
          isBegun = true;
          const answer = new Response(stream, { status: this.status, headers: this.headers });
          resolve(Object.defineProperty(answer, "url", { value: String(url) }));
        }
        if (part !== undefined) body.enqueue(typeof part === "string" ? text.encode(part) : new Uint8Array(part));
      },
      end(part) {
        this.write(part);
        over(() => body.close());
      },
      destroy: () => broken(new TypeError("terminated")),
      on: (_, run) => void closing.push(run),
    };
    server.open.add(response);
    signal?.addEventListener("abort", () => broken(signal.reason));
    const request = { method, url: pathname + search, headers: Object.fromEntries(headers) };
    setTimeout(() => server.handler({ ...request, socket: response }, response), 0);
  });
