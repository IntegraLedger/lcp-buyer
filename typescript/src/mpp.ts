// The Payment protocol, MPP, and its `charge` intent: how an offer is read, a payment is presented and a receipt is
// understood. The act itself is made by the part of the ledger that it stands on. Every step that places H or reads
// it back is @integraledger/lcp's.
import { hashesEqual } from "@integraledger/lcp-core";
import {
  PLACES,
  encodeCredentialHeader,
  readChallenge,
  readCredential,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import { challengesIn, termsIn } from "./challenges.js";
import { failed } from "./errors.js";
import { answeredAt, jsonIn } from "./http.js";
import { endIn } from "./life.js";
import { accountFor, whyNotBy, mppPartFor, type Payers } from "./payers.js";
import { nameOf, textOf, whyNotFor } from "./prices.js";
import type { PaymentProtocol, PriceRead } from "./protocol.js";
import type { Price } from "./types.js";
import { given, messageOf, must, textIn } from "./values.js";

const RECEIPT = "Payment-Receipt";
/** How long a signature is made for when a challenge does not say when it ends, in seconds. */
const NO_EXPIRY = 300;

/** Whether a challenge has any legal context, whole or broken: a broken one is never taken for none. */
const hasLegalContext = (opaque: string | undefined): boolean => {
  const map = jsonIn(opaque ?? null);
  return map !== undefined && Object.values(PLACES.opaque).some((name) => name in map);
};

/**
 * The challenges that carry H, and when the seller answered: a challenge ends at a time, and an offer is read first.
 */
type Offer = { challenges: Challenge[]; at: string };
const offerOf = (offer: unknown) => offer as Offer;

/** For how many seconds a signature is made, for a challenge that was read at this time. */
const secondsOf = ({ expires }: Challenge, at: string) =>
  expires === undefined ? NO_EXPIRY : Math.floor((Date.parse(expires) - Date.parse(at)) / 1000);

/**
 * Reads one of the seller's challenges as a price, and why it cannot be paid. A price that nobody could sign for is
 * none.
 */
function priceOf(challenge: Challenge, at: string, by: Payers): PriceRead {
  const { method, intent, id, realm } = challenge;
  if (intent !== "charge") return { why: `the intent ${intent} is not one this package pays on a ledger` };
  try {
    const terms = termsIn(challenge);
    if (terms === undefined) return { why: "it asks for no amount in a currency" };
    const { amount, currency, header, request } = terms;
    const { hash } = readChallenge(challenge);
    const part = mppPartFor(method, by);
    const network = part?.network(request);
    const price: Price = {
      id: nameOf({ protocol: "mpp", method, intent, id, realm, request }),
      amount,
      currency,
      ...textOf(network, currency, amount),
      ...given({ to: textIn(request["recipient"]), network }),
      method,
      intent,
      seconds: secondsOf(challenge, at),
      agreesOnly: part?.agreesOnly({ request, challenge }, hash) ?? amount === "0",
      header,
      request,
    };
    const why = part?.whyNot({ request, challenge }, hash) ?? whyNotFor(price);
    if (why !== undefined) return part === undefined ? { price, why } : { why };
    return { price, ...given({ why: whyNotBy(price, by) }) };
  } catch (error) {
    return { why: messageOf(error) };
  }
}

const pricesOf = (offer: unknown, by: Payers) => {
  const { challenges, at } = offerOf(offer);
  return challenges.map((challenge) => ({ challenge, ...priceOf(challenge, at, by) }));
};

export const mpp: PaymentProtocol = {
  name: "mpp",

  readOffer(response, now) {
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
      const at = new Date(answeredAt(response, now)).toISOString();
      return { is: "offer", h, legalContextUrl, offer: { challenges, at } satisfies Offer };
    } catch (error) {
      return { is: "broken", reason: `the offer's legal context is broken: ${messageOf(error)}` };
    }
  },

  prices: (offer, by) =>
    pricesOf(offer, by).map(({ challenge, why, ...read }) => ({
      ...given({ price: read.price }),
      ...(why === undefined ? {} : { why: `${challenge.method}: ${why}` }),
    })),

  async prepare(by, offer, price, h, life) {
    const found = pricesOf(offer, by).find((one) => one.price?.id === price.id);
    const { challenge } = found ?? {};
    if (challenge === undefined) throw failed("disagree", "the seller's offer has no such price");
    const { address, mpp: pays } = must(accountFor(price, by), "account that pays this price");
    const sign = await must(pays, "way to pay by MPP").prepare({ request: price.request, challenge }, h, life);
    return async () => {
      const act = await sign();
      const credential = { challenge, payload: act.payload, source: `did:pkh:${price.network}:${address}` };
      if (!hashesEqual(readCredential(credential).hash, h)) throw failed("disagree", "the payment does not name H");
      return {
        does: price.agreesOnly ? "agrees" : "pays",
        price,
        headers: { [price.header]: encodeCredentialHeader(credential) },
        ...endIn(act, life),
        signer: address,
      };
    };
  },

  /**
   * A receipt is a success. MPP has no answer that says plainly that a payment was not taken: a slow processor is
   * sometimes answered as a refusal.
   */
  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(RECEIPT));
    const reference = textIn(receipt?.["reference"]);
    return {
      ...(receipt?.["status"] === "success" ? { payment: "taken" } : {}),
      ...given({ reference }),
    };
  },
};
