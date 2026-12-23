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
import { signAct, whyNot } from "./eip3009.js";
import { isObject, jsonIn, messageOf, textIn, type Json } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import type { Option } from "./types.js";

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

/** Why a requirement cannot be paid here, or undefined when it can. */
function whyNotRequirement(requirement: PaymentRequirements): string | undefined {
  try {
    domainFromRequirements(requirement);
  } catch (error) {
    return messageOf(error);
  }
  const { maxTimeoutSeconds, asset, extra } = requirement;
  if (!Number.isSafeInteger(maxTimeoutSeconds) || maxTimeoutSeconds <= 0) {
    return `maxTimeoutSeconds is not a whole number of seconds: ${maxTimeoutSeconds}`;
  }
  const contract = extra?.["verifyingContract"];
  if (contract !== undefined && String(contract).toLowerCase() !== asset.toLowerCase()) {
    return "it asks for a signature for a contract other than the token";
  }
  return whyNot(requirement);
}

/** A payment of nothing buys nothing by itself: it makes the agreement. */
const optionOf = ({ network, asset, amount, payTo }: PaymentRequirements): Option => ({
  network,
  asset,
  amount,
  payTo,
  agreesOnly: amount === "0",
});

const offerOf = (offer: unknown) => offer as PaymentRequired;

function requirementOf(offer: unknown, { network, asset, amount, payTo }: Option): PaymentRequirements {
  const found = offerOf(offer).accepts.find(
    (one) =>
      one.network === network &&
      one.asset === asset &&
      one.amount === amount &&
      one.payTo === payTo &&
      whyNotRequirement(one) === undefined,
  );
  if (found === undefined) throw new Error("the seller's offer has no such way to pay");
  return found;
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
      return { is: "offer", h: read.hash, legalContextUrl: read.legalContextUrl, offer };
    } catch (error) {
      return { is: "broken", reason: `the offer's legal context is broken: ${messageOf(error)}` };
    }
  },

  options(offer) {
    const usable: Option[] = [];
    const unusable: string[] = [];
    for (const requirement of offerOf(offer).accepts) {
      const why = whyNotRequirement(requirement);
      if (why === undefined) usable.push(optionOf(requirement));
      else unusable.push(`${requirement.scheme} on ${requirement.network}: ${why}`);
    }
    return { usable, unusable };
  },

  usableSeconds: (offer, option) => requirementOf(offer, option).maxTimeoutSeconds,

  async sign(signer, offer, option, h, until) {
    const { resource, extensions } = offerOf(offer);
    const accepted = requirementOf(offer, option);
    const act = await signAct(signer, domainFromRequirements(accepted), option, h, until);
    const payment: PaymentPayload = {
      x402Version: 2,
      resource,
      accepted,
      payload: { ...payloadFromSignedAct(act, accepted) },
      ...(extensions === undefined ? {} : { extensions }),
    };
    const named = readPaymentPayload(payment);
    if (named === null || !hashesEqual(named.hash, h)) throw new Error("the payment does not name H");
    return {
      does: option.agreesOnly ? "agrees" : "pays",
      headers: { [HEADERS.paymentSignature]: encodePaymentSignatureHeader(payment) },
      until: until.toISOString(),
      signer: signer.address,
      network: option.network,
      asset: option.asset,
    };
  },

  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(PAYMENT_RESPONSE), "base64");
    if (receipt === undefined) return {};
    const transaction = textIn(receipt["transaction"]);
    const network = textIn(receipt["network"]);
    const reason = textIn(receipt["errorMessage"]) ?? textIn(receipt["errorReason"]);
    const refused =
      response.status === 402 &&
      receipt["success"] === false &&
      transaction === undefined &&
      receipt["errorReason"] !== "settlement_pending";
    return {
      ...(receipt["success"] === true ? { payment: "taken" } : refused ? { payment: "refused" } : {}),
      ...(transaction === undefined ? {} : { transaction }),
      ...(network === undefined ? {} : { network }),
      ...(reason === undefined ? {} : { reason }),
    };
  },
};
