// x402 version 2, and its `exact` scheme: how an offer is read, a payment is presented and a receipt is understood.
// The act itself is made by the part of the ledger that it stands on. Every step that places H or reads it back is
// @integraledger/lcp's.
import { hashesEqual } from "@integraledger/lcp-core";
import {
  HEADERS,
  PLACES,
  decodePaymentRequiredHeader,
  encodePaymentSignatureHeader,
  readPaymentPayload,
  readPaymentRequired,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
} from "@integraledger/lcp/protocols/x402";
import { failed } from "./errors.js";
import { jsonIn } from "./http.js";
import { endIn } from "./life.js";
import { accountFor, whyNotBy, x402PartFor, type Payers } from "./payers.js";
import { amountOf, nameOf, textOf, whyNotFor } from "./prices.js";
import type { PaymentProtocol, PriceRead } from "./protocol.js";
import type { Json, Price } from "./types.js";
import { given, isObject, messageOf, must, textIn } from "./values.js";

const PAYMENT_RESPONSE = "PAYMENT-RESPONSE";

/** Whether an offer has any legal context, whole or broken: a broken one is never taken for none. */
function hasLegalContext(offer: Json): boolean {
  if (isObject(offer["extensions"]) && PLACES.extension in offer["extensions"]) return true;
  const accepts = Array.isArray(offer["accepts"]) ? offer["accepts"] : [];
  return accepts.some((entry) => {
    const extra: unknown = isObject(entry) ? entry["extra"] : undefined;
    return isObject(extra) && Object.values(PLACES.extra).some((name) => name in extra);
  });
}

const offerOf = (offer: unknown) => offer as PaymentRequired;

/**
 * The member of a requirement's `extra` by which a seller says that it asks for the agreement alone, where its ledger
 * cannot move 0.
 */
const AGREES_ONLY = "lcpAgreement";

const whyNotAt = (ask: () => string | undefined): string | undefined => {
  try {
    return ask();
  } catch (error) {
    return messageOf(error);
  }
};

/**
 * Reads one of the seller's requirements as a price, and why it cannot be paid. A price that nobody could sign for is
 * none.
 */
function priceOf(requirement: PaymentRequirements, h: Uint8Array, by: Payers): PriceRead {
  const { network, asset: currency, amount, payTo: to, maxTimeoutSeconds: seconds, extra } = requirement;
  const isMarked = extra?.[AGREES_ONLY] === true;
  // How long it lives is shown beside the price, and changes no price.
  const { maxTimeoutSeconds: _, ...named } = requirement;
  const price: Price = {
    id: nameOf({ protocol: "x402", ...named }),
    amount,
    currency,
    ...textOf(network, currency, amount),
    to,
    network,
    intent: "charge",
    seconds,
    // A payment of nothing buys nothing by itself: it makes the agreement. So does one that the seller marks as no
    // price.
    agreesOnly: amount === "0" || isMarked,
    header: HEADERS.paymentSignature,
    request: { ...requirement },
  };
  const part = x402PartFor(price, by);
  const why = whyNotAt(() => part?.whyNot(requirement, h)) ?? whyNotFor(price);
  if (why !== undefined) return part === undefined ? { price, why } : { why };
  if (part !== undefined && isMarked && !part.isLeast(requirement))
    return { why: `it is called an agreement alone, and asks for more than that moves: ${amountOf(price)}` };
  return { price, ...given({ why: whyNotBy(price, by) }) };
}

export const x402: PaymentProtocol = {
  name: "x402",

  readOffer(response) {
    const header = response.headers.get(HEADERS.paymentRequired);
    const seen = jsonIn(header);
    if (header === null || seen === undefined || !hasLegalContext(seen)) return { is: "no-agreement" };
    try {
      const offer = decodePaymentRequiredHeader(header);
      const read = readPaymentRequired(offer);
      if (read === null) {
        return { is: "not-for-us", reason: "the offer's legal context is of a type this package does not recognise" };
      }
      return { is: "offer", h: read.hash, legalContextUrl: read.legalContextUrl, offer: { ...offer } };
    } catch (error) {
      return { is: "broken", reason: `the seller's offer cannot be read: ${messageOf(error)}` };
    }
  },

  prices(offer, by) {
    const h = readPaymentRequired(offerOf(offer))?.hash;
    if (h === undefined) throw failed("bad-form", "the offer has no legal context");
    return offerOf(offer).accepts.map((one) => {
      const { why, ...read } = priceOf(one, h, by);
      return why === undefined ? read : { ...read, why: `${one.scheme} on ${one.network}: ${why}` };
    });
  },

  async prepare(by, offer, price, h, life) {
    const { resource, extensions } = offerOf(offer);
    const accepted = price.request as unknown as PaymentRequirements;
    const { address, x402: pays } = must(accountFor(price, by), "account that pays this price");
    const sign = await must(pays, "way to pay by x402").prepare(accepted, h, life);
    return async () => {
      const act = await sign();
      const payment: PaymentPayload = {
        x402Version: 2,
        resource,
        accepted,
        payload: act.payload,
        ...given({ extensions }),
      };
      const named = readPaymentPayload(payment);
      if (named === null || !hashesEqual(named.hash, h)) throw failed("disagree", "the payment does not name H");
      return {
        does: price.agreesOnly ? "agrees" : "pays",
        price,
        headers: { [price.header]: encodePaymentSignatureHeader(payment) },
        ...endIn(act, life),
        signer: address,
      };
    };
  },

  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(PAYMENT_RESPONSE));
    if (receipt === undefined) return {};
    const reference = textIn(receipt["transaction"]);
    const network = textIn(receipt["network"]);
    const reason = textIn(receipt["errorMessage"]) ?? textIn(receipt["errorReason"]);
    const refused =
      response.status === 402 &&
      receipt["success"] === false &&
      reference === undefined &&
      receipt["errorReason"] !== "settlement_pending";
    return {
      ...(receipt["success"] === true ? { payment: "taken" } : refused ? { payment: "refused" } : {}),
      ...given({ reference, network, reason }),
    };
  },
};
