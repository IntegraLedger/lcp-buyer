// A buyer that meets a stand-in seller: what is signed, what the card is asked for and what is sent are counted, for the counts
// are what a buyer's money rests on. `answers` may answer in the seller's place: that is a seller that lies, or one that breaks.
import assert from "node:assert/strict";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import {
  HEADERS,
  decodeChallengeHeader,
  encodeChallengeHeader,
  encodeCredentialHeader,
  encodeRequest,
} from "@integraledger/lcp/protocols/mpp";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { openSeller } from "./seller.mjs";

export async function meet(t, { seller: selling, answers, ...options } = {}) {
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
    return (await answers?.({ ...call, go: () => fetch(url, init), seller })) ?? fetch(url, init);
  };
  const saved = [];
  const settings = {
    signer,
    card,
    allowHttp: true,
    fetch: fetching,
    wait: { total: 5, first: 0.02, most: 0.1 },
    save: (one) => void saved.push(one),
    ...options,
  };
  return { seller, count, signer, signed, sent, saved, settings, buyer: lcpBuyer(settings) };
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
export const isBought = (told) => is(told, "bought", undefined, "moved");

/** A wait that is soon over: one sending, and a second that does not come. */
export const SHORT = { total: 0.25, first: 5 };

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
