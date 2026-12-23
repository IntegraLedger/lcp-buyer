// The Payment protocol, MPP: its `evm` method's `charge` intent, whose nonce is made from H and published words. Every step
// that places H or reads it back is @integraledger/lcp's.
import { hashesEqual, readHashHex } from "@integraledger/lcp-core";
import {
  CREDENTIAL_TYPE,
  INTENT,
  METHOD,
  bindingOf,
  domainFromRequest,
  nonceFor,
  payloadFromSignedAct,
  readTerms,
  type Role,
} from "@integraledger/lcp/pairings/mpp-charge-evm";
import {
  HEADERS,
  PLACES,
  decodeRequest,
  encodeCredentialHeader,
  readChallenge,
  readCredential,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import { challengesIn } from "./challenges.js";
import { nameOf, signAct, textOf, whyNot } from "./eip3009.js";
import { given, isObject, jsonIn, messageOf, textIn } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import type { Price } from "./types.js";

const RECEIPT = "Payment-Receipt";
/** How long a signature is made for when a challenge does not say when it ends, in seconds. */
const NO_EXPIRY = 300;

/** Whether a challenge has any legal context, whole or broken: a broken one is never taken for none. */
const hasLegalContext = (opaque: string | undefined): boolean => {
  const map = jsonIn(opaque ?? null, "base64url");
  return map !== undefined && Object.values(PLACES.opaque).some((name) => name in map);
};

/** The challenges that carry H, and when the seller answered: a challenge ends at a time, and an offer is read first. */
type Offer = { challenges: Challenge[]; at: string };
const offerOf = (offer: unknown) => offer as Offer;

/** Reads one of the seller's challenges as a price, or gives why it cannot be paid here. */
function priceOf(challenge: Challenge, at: string): { price: Price; role: Role } | string {
  const { method, intent, id, realm, expires, header = HEADERS.credential } = challenge;
  if (method !== METHOD || intent !== INTENT) return `the intent ${intent} is not one this package pays on a ledger`;
  try {
    const request = decodeRequest(challenge.request);
    const { amount, currency, recipient: to, chainId } = readTerms(request);
    const seconds = expires === undefined ? NO_EXPIRY : Math.floor((Date.parse(expires) - Date.parse(at)) / 1000);
    const why = whyNot({ amount, currency, to, seconds });
    if (why !== undefined) return why;
    domainFromRequest(request);
    const types: unknown = isObject(request["methodDetails"]) ? request["methodDetails"]["credentialTypes"] : undefined;
    if (Array.isArray(types) && !types.includes(CREDENTIAL_TYPE))
      return `it takes no ${CREDENTIAL_TYPE}, which carries H`;
    // The nonce is made from the challenge's id and realm: only an id and a realm made from H give one that shows it.
    const { hash } = readChallenge(challenge);
    const role = (["charge", "agreement"] as const).find((one) => {
      const made = bindingOf(hash, one, chainId, currency);
      return made.id === id && made.realm === realm;
    });
    if (role === undefined) return "its id and realm are not made from H, so a payment would not carry H";
    if (role === "agreement" && amount !== "0") return "it is called an agreement alone, and asks for money";
    const network = `eip155:${chainId}`;
    const price: Price = {
      id: nameOf({ protocol: "mpp", method, intent, id, realm, request }),
      amount,
      currency,
      ...textOf(network, currency, amount),
      to,
      network,
      method,
      intent,
      seconds,
      agreesOnly: role === "agreement",
      header,
      request,
    };
    return { price, role };
  } catch (error) {
    return messageOf(error);
  }
}

const pricesOf = (offer: unknown) => {
  const { challenges, at } = offerOf(offer);
  return challenges.map((challenge) => ({ challenge, read: priceOf(challenge, at) }));
};

export const mpp: PaymentProtocol = {
  name: "mpp",

  readOffer(response) {
    const { challenges: all, unreadable } = challengesIn(response);
    const challenges = all.filter(({ opaque }) => hasLegalContext(opaque));
    if (challenges.length === 0 && unreadable.some(({ opaque }) => hasLegalContext(opaque))) {
      return { is: "broken", reason: "the seller's challenge names an agreement, and cannot be read" };
    }
    try {
      const [first, ...others] = challenges.map(readChallenge);
      if (first === undefined) return { is: "no-agreement" };
      const { hash: h, legalContextUrl } = first;
      if (others.some((one) => !hashesEqual(one.hash, h) || one.legalContextUrl !== legalContextUrl)) {
        return { is: "broken", reason: "the seller's challenges name more than one agreement" };
      }
      const date = Date.parse(response.headers.get("date") ?? "");
      const at = new Date(Number.isNaN(date) ? Date.now() : date).toISOString();
      return { is: "offer", h, legalContextUrl, offer: { challenges, at } satisfies Offer };
    } catch (error) {
      return { is: "broken", reason: `the offer's legal context is broken: ${messageOf(error)}` };
    }
  },

  prices(offer) {
    const all = pricesOf(offer);
    return {
      payable: all.flatMap(({ read }) => (typeof read === "string" ? [] : [read.price])),
      unpayable: all.flatMap(({ challenge, read }) =>
        typeof read === "string" ? [`${challenge.method}: ${read}`] : [],
      ),
    };
  },

  async sign(signer, offer, price, h, until) {
    const taken = pricesOf(offer).find(({ read }) => typeof read !== "string" && read.price.id === price.id);
    if (taken === undefined || typeof taken.read === "string") throw new Error("the seller's offer has no such price");
    const { challenge, read } = taken;
    const nonce = readHashHex(nonceFor(h, read.role, readTerms(price.request).chainId, price.currency));
    const act = await signAct(signer, domainFromRequest(price.request), price, nonce, until);
    const source = `did:pkh:${price.network}:${signer.address}`;
    const credential = { challenge, payload: payloadFromSignedAct(act, price.request), source };
    if (!hashesEqual(readCredential(credential).hash, h)) throw new Error("the payment does not name H");
    return {
      does: price.agreesOnly ? "agrees" : "pays",
      price,
      headers: { [price.header]: encodeCredentialHeader(credential) },
      until: until.toISOString(),
      signer: signer.address,
    };
  },

  /**
   * A receipt is a success. MPP has no answer that says plainly that a payment was not taken: a slow processor is
   * sometimes answered as a refusal.
   */
  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(RECEIPT), "base64url");
    const reference = textIn(receipt?.["reference"]);
    return {
      ...(receipt?.["status"] === "success" ? { payment: "taken" } : {}),
      ...given({ reference }),
    };
  },
};
