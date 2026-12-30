// A buyer that meets a stand-in seller: what is signed, what the card is asked for and what is sent are counted, for the counts
// are what a buyer's money rests on. `answers` may answer in the seller's place: that is a seller that lies, or one that breaks.
import assert from "node:assert/strict";
import { TABLE, lcpBuyer } from "@integraledger/lcp-buyer";
import {
  HEADERS,
  decodeChallengeHeader,
  encodeChallengeHeader,
  encodeCredentialHeader,
  encodeRequest,
} from "@integraledger/lcp/protocols/mpp";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { LEDGERS } from "./ledgers.mjs";
import { openSeller } from "./seller.mjs";

export async function meet(t, { seller: selling, answers, own, ...options } = {}) {
  const seller = await openSeller(selling);
  t.after(seller.close);
  const count = { TransferWithAuthorization: 0, PayUnderAgreement: 0, CollectAgain: 0, card: 0 };
  const key = privateKeyToAccount(generatePrivateKey());
  const signed = [];
  const signer = {
    address: key.address,
    signTypedData: (typed) => {
      count[typed.primaryType]++;
      signed.push(typed);
      return key.signTypedData(typed);
    },
  };
  // The buyer's accounts on the other ledgers that the seller is paid on, and what their settings were asked for. `own` changes them.
  const asked = { facts: 0, act: 0, text: 0 };
  const others = (selling?.on ?? []).filter((one) => one !== "evm");
  const { facts, sign, ...more } = own ?? {};
  const ledgers = Object.fromEntries(
    others.map((one) => [LEDGERS[one].network, LEDGERS[one].open({ ...more, standIn: { facts, sign } }, asked)]),
  );
  const card = async (asked) => {
    const challenge = decodeChallengeHeader(asked.headers.get(HEADERS.challenge));
    return encodeCredentialHeader({ challenge, payload: { spt: `token-${++count.card}` } });
  };
  const sent = [];
  const fetching = async (url, init) => {
    const headers = new Headers(init?.headers);
    const byCard = headers.has("LCP-Payment-Signature");
    const pays = headers.has("PAYMENT-SIGNATURE") || (headers.get("authorization") ?? "").startsWith("Payment ");
    const call = { url: String(url), headers, byCard, pays, agreement: String(url).includes("/agreements/") };
    sent.push(call);
    // An answer made here comes no sooner than one from a network could: a call that never stops asking does not stop the clock.
    await new Promise((resolve) => setImmediate(resolve));
    return (await answers?.({ ...call, go: (to = url) => fetch(to, init), seller })) ?? fetch(url, init);
  };
  const saved = [];
  const settings = {
    signer,
    ...(others.length > 0 ? { ledgers } : {}),
    card,
    allowHttp: true,
    fetch: fetching,
    wait: { total: 600, first: 0.02, most: 0.1 },
    save: (one) => void saved.push(one),
    ...options,
  };
  return { seller, count, asked, signer, signed, sent, saved, settings, buyer: lcpBuyer(settings) };
}

/** The same, with an agreement by MPP accepted once. `pay` accepts again, for the first price that was shown. */
export async function agreed(t, options) {
  const all = await meet(t, options);
  const { h } = await all.buyer.ask(`${all.seller.url}/mpp`);
  const first = await all.buyer.accept(h);
  assert.equal(first.outcome, "agreed");
  const pays = first.prices[0]?.id;
  return { ...all, h, first, pays, pay: (own) => all.buyer.accept(h, { pays, ...own }) };
}

export const is = ({ outcome, offer, money }, ...expected) => assert.deepEqual([outcome, offer, money], expected);
/** Its `next` does not have a sentence, which is named as in the shared table: by its words it would not be found once they change. */
export const saysNo = ({ next }, sentence) => {
  const [begins] = TABLE.sentences[sentence].split("{");
  assert.ok(begins.length > 10 && !next.includes(begins), `it says \`${sentence}\`: ${next}`);
};
export const isBought = (told) => is(told, "bought", undefined, "moved");

/** No check hangs for longer than this, in milliseconds. It is a limit for a fault, and nothing is measured by it. */
export const LIMIT = Number(process.env.CHECK_LIMIT ?? 120_000);

// A call waits before it sends again. The checks go by that event and by no time, so that a busy machine changes nothing: each such
// wait has a length of its own, which no other timer has, and is known by it.
const waits = new Map();
const setReal = globalThis.setTimeout;
globalThis.setTimeout = (run, ms, ...more) => waits.get(ms)?.(run) ?? setReal(run, ms, ...more);
function waitKnownBy(begun) {
  const first = 100_000 + waits.size;
  waits.set(first * 1000, begun);
  return { total: 1_000_000, first, most: first };
}

/** Options for a call that sends so many times, one after the other, and is ended when it would wait to send once more. */
export function sendings(most) {
  const stop = new AbortController();
  let sent = 0;
  const wait = waitKnownBy((run) => {
    if (++sent < most) return setReal(run, 0);
    queueMicrotask(() => stop.abort(new Error("enough was sent")));
    return setReal(() => {}, 0);
  });
  return { wait, signal: stop.signal };
}

/** Options for a call that has sent once, and sends again when it is woken. */
export function sleeping() {
  const [asleep, woken] = [Promise.withResolvers(), Promise.withResolvers()];
  const wait = waitKnownBy((run) => {
    asleep.resolve();
    void woken.promise.then(run);
    return setReal(() => {}, 0);
  });
  return { options: { wait }, asleep: asleep.promise, wake: woken.resolve };
}

/** An answer in a word of `LCP-Outcome`. */
export const say = (word, status = 402, body = {}, headers = {}) =>
  new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { ...(word === undefined ? {} : { "LCP-Outcome": word }), ...headers },
  });

/** One request for a payment by card, as a header's value. */
export const cardRequest = (request = {}, challenge = {}) =>
  encodeChallengeHeader({
    id: "request-1",
    realm: "the seller",
    method: "stripe",
    intent: "charge",
    expires: new Date(Date.now() + 60_000).toISOString(),
    ...challenge,
    request: encodeRequest({ amount: "500", currency: "usd", methodDetails: { networkId: "acct_seller" }, ...request }),
  });
/** The seller's answer that the agreement stands, with such requests. */
export const asks = (...requests) => say("agreed", 402, {}, { [HEADERS.challenge]: requests.join(", ") });

/** Fails as a lost connection does. */
export const lose = () => {
  throw new Error("the connection was lost");
};
/** Does something the first time alone. */
export const once = (what) => {
  let done = false;
  return (...given) => {
    if (done) return undefined;
    done = true;
    return what(...given);
  };
};
