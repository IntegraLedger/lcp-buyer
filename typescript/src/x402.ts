// x402 version 2, the `exact` scheme on EVM networks: the authorization's nonce is H itself. Every step that places H or
// reads it back is @integraledger/lcp's.
import { hashesEqual } from "@integraledger/lcp-core";
import { domainFromRequirements, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-evm";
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
import { nameOf, signAct, textOf, whyNot } from "./eip3009.js";
import { given, isObject, jsonIn, messageOf, textIn } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import type { Json, Price } from "./types.js";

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

/** Reads one of the seller's requirements as a price, or gives why it cannot be paid here. */
function priceOf(requirement: PaymentRequirements): Price | string {
  const { network, asset: currency, amount, payTo: to, maxTimeoutSeconds: seconds, extra } = requirement;
  try {
    domainFromRequirements(requirement);
  } catch (error) {
    return messageOf(error);
  }
  const contract = extra?.["verifyingContract"];
  if (contract !== undefined && String(contract).toLowerCase() !== currency.toLowerCase()) {
    return "it asks for a signature for a contract other than the token";
  }
  const why = whyNot({ amount, currency, to, seconds });
  if (why !== undefined) return why;
  // How long it lives is shown beside the price, and changes no price.
  const { maxTimeoutSeconds: _, ...named } = requirement;
  return {
    id: nameOf({ protocol: "x402", ...named }),
    amount,
    currency,
    ...textOf(network, currency, amount),
    to,
    network,
    intent: "charge",
    seconds,
    // A payment of nothing buys nothing by itself: it makes the agreement.
    agreesOnly: amount === "0",
    header: HEADERS.paymentSignature,
    request: { ...requirement },
  };
}

export const x402: PaymentProtocol = {
  name: "x402",

  readOffer(response) {
    const header = response.headers.get(HEADERS.paymentRequired);
    const seen = jsonIn(header, "base64");
    if (header === null || seen === undefined || !hasLegalContext(seen)) return { is: "no-agreement" };
    try {
      const offer = decodePaymentRequiredHeader(header);
      const read = readPaymentRequired(offer);
      if (read === null) {
        return { is: "not-for-us", reason: "the offer's legal context is of a type this package does not recognise" };
      }
      return { is: "offer", h: read.hash, legalContextUrl: read.legalContextUrl, offer: { ...offer } };
    } catch (error) {
      return { is: "broken", reason: `the offer's legal context is broken: ${messageOf(error)}` };
    }
  },

  prices(offer) {
    const read = offerOf(offer).accepts.map((one) => ({ one, price: priceOf(one) }));
    return {
      payable: read.flatMap(({ price }) => (typeof price === "string" ? [] : [price])),
      unpayable: read.flatMap(({ one, price }) =>
        typeof price === "string" ? [`${one.scheme} on ${one.network}: ${price}`] : [],
      ),
    };
  },

  async sign(signer, offer, price, h, until) {
    const { resource, extensions } = offerOf(offer);
    const accepted = price.request as unknown as PaymentRequirements;
    const act = await signAct(signer, domainFromRequirements(accepted), price, h, until);
    const payment: PaymentPayload = {
      x402Version: 2,
      resource,
      accepted,
      payload: { ...payloadFromSignedAct(act, accepted) },
      ...given({ extensions }),
    };
    const named = readPaymentPayload(payment);
    if (named === null || !hashesEqual(named.hash, h)) throw new Error("the payment does not name H");
    return {
      does: price.agreesOnly ? "agrees" : "pays",
      price,
      headers: { [price.header]: encodePaymentSignatureHeader(payment) },
      until: until.toISOString(),
      signer: signer.address,
    };
  },

  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(PAYMENT_RESPONSE), "base64");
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
