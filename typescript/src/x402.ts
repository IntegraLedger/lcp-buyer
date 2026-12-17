// x402 version 2, the `exact` scheme on EVM networks, with an EIP-3009 authorization whose nonce is H. Every step that
// places H or reads it back is @integraledger/lcp's. The token takes each signer's nonce once, so a signer's H is paid
// at most once however often the payment is sent.
import { hashesEqual, writeHashHex } from "@integraledger/lcp-core";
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
import { buildTransferWithAuthorization, encodeSignedAct, readSignedAct } from "@integraledger/lcp/rails/evm";
import { domainFromRequirements, payloadFromSignedAct, signedActFromPayload } from "@integraledger/lcp/pairings/x402-exact-evm";
import { findDefaultAsset } from "@x402/evm";
import { messageOf, readAtMost } from "./http.js";
import type { AnswerRead, OfferRead, PaymentProtocol } from "./protocol.js";
import { TABLE } from "./shared.js";
import type { Hex, Option, SignedPayment, Signer } from "./types.js";

const PAYMENT_RESPONSE = "PAYMENT-RESPONSE";
const DECIMAL = /^(0|[1-9][0-9]*)$/;
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const LARGEST_REASON = 65_536;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

/** A header of base64 JSON, or undefined when it is not one. Only for looking: LCP's own reader decides what is read. */
function look(value: string | null): Json | undefined {
  if (value === null) return undefined;
  try {
    const read: unknown = JSON.parse(Buffer.from(value, "base64").toString("utf8"));
    return isObject(read) ? read : undefined;
  } catch {
    return undefined;
  }
}

/** Whether an offer has any legal context, whole or broken: a broken one is never taken for none. */
function hasLegalContext(offer: Json): boolean {
  if (isObject(offer["extensions"]) && PLACES.extension in offer["extensions"]) return true;
  const accepts = Array.isArray(offer["accepts"]) ? offer["accepts"] : [];
  return accepts.some((entry) => isObject(entry) && isObject(entry["extra"]) && Object.values(PLACES.extra).some((name) => name in (entry["extra"] as Json)));
}

const optionOf = (r: PaymentRequirements): Option => ({ scheme: r.scheme, network: r.network, asset: r.asset, amount: r.amount, payTo: r.payTo });

/** Why a requirement cannot be paid here, or undefined when it can. */
function whyNot(requirement: PaymentRequirements): string | undefined {
  try {
    domainFromRequirements(requirement);
  } catch (error) {
    return messageOf(error);
  }
  if (!DECIMAL.test(requirement.amount)) return `the amount is not a whole number: ${requirement.amount}`;
  for (const name of ["asset", "payTo"] as const) if (!ADDRESS.test(requirement[name])) return `${name} is not an address: ${requirement[name]}`;
  if (!Number.isSafeInteger(requirement.maxTimeoutSeconds) || requirement.maxTimeoutSeconds <= 0) {
    return `maxTimeoutSeconds is not a whole number of seconds: ${requirement.maxTimeoutSeconds}`;
  }
  const contract = requirement.extra?.["verifyingContract"];
  if (contract !== undefined && String(contract).toLowerCase() !== requirement.asset.toLowerCase()) {
    return "it asks for a signature for a contract other than the token";
  }
  return undefined;
}

const offerOf = (offer: unknown) => offer as PaymentRequired;

function requirementOf(offer: unknown, option: Option): PaymentRequirements {
  const found = offerOf(offer).accepts.find(
    (r) => whyNot(r) === undefined && (Object.keys(option) as (keyof Option)[]).every((name) => r[name] === option[name]),
  );
  if (found === undefined) throw new Error(`the seller's offer has no such way to pay: ${JSON.stringify(option)}`);
  return found;
}

/** Reads H and the link to the agreement from a seller's 402. */
export function readOffer(response: Response): OfferRead {
  const header = response.headers.get(HEADERS.paymentRequired);
  const seen = look(header);
  if (header === null || seen === undefined || !hasLegalContext(seen)) return { is: "no-agreement" };
  try {
    const offer = decodePaymentRequiredHeader(header);
    const read = readPaymentRequired(offer);
    if (read === null) return { is: "not-for-us", reason: "the offer's legal context is of a type this package does not recognise" };
    return { is: "offer", h: read.hash, legalContextUrl: read.legalContextUrl, offer };
  } catch (error) {
    return { is: "broken", reason: `the offer's legal context is broken: ${messageOf(error)}` };
  }
}

/** The ways to pay that can be used, in the seller's order, and why each of the others cannot. */
export function readOptions(offer: unknown): { usable: Option[]; unusable: string[] } {
  const usable: Option[] = [];
  const unusable: string[] = [];
  for (const requirement of offerOf(offer).accepts) {
    const why = whyNot(requirement);
    if (why === undefined) usable.push(optionOf(requirement));
    else unusable.push(`${requirement.scheme} on ${requirement.network}: ${why}`);
  }
  return { usable, unusable };
}

/** Signs the seller's terms with H as the authorization's nonce, reads H back, and gives the payment to present. */
export async function signPayment(signer: Signer, offer: unknown, option: Option, h: Uint8Array, until: Date): Promise<SignedPayment> {
  const { resource, extensions } = offerOf(offer);
  const accepted = requirementOf(offer, option);
  const typed = buildTransferWithAuthorization(
    domainFromRequirements(accepted),
    {
      from: signer.address,
      to: accepted.payTo as Hex,
      value: BigInt(accepted.amount),
      validAfter: 0n,
      validBefore: BigInt(Math.floor(until.getTime() / 1000)),
    },
    h,
  );
  const signature = await signer.signTypedData(typed);
  const message: PaymentPayload = {
    x402Version: 2,
    resource,
    accepted,
    payload: payloadFromSignedAct(encodeSignedAct({ domain: typed.domain, message: typed.message, signature }), accepted) as unknown as Json,
    ...(extensions === undefined ? {} : { extensions }),
  };
  // As the seller will read it: the H the payment names, and the H its signed act carries.
  const named = readPaymentPayload(message);
  const carried = await readSignedAct(signedActFromPayload(message.payload, accepted));
  if (named === null || !hashesEqual(named.hash, h) || !hashesEqual(carried.hash, h)) throw new Error("the signed payment does not carry H");
  return { ...optionOf(accepted), signer: signer.address, until: until.toISOString(), message };
}

/** The header that presents a payment. */
export function presentPayment(payment: SignedPayment): Record<string, string> {
  return { [HEADERS.paymentSignature]: encodePaymentSignatureHeader(payment.message as PaymentPayload) };
}

const text = (value: unknown): string | undefined => (typeof value === "string" && value !== "" ? value : undefined);

/** What a seller said beside its state: x402's own message, or the reason in a JSON body. It reads the body. */
async function reasonOf(response: Response, receipt: Json | undefined): Promise<string | undefined> {
  const said = text(receipt?.["errorMessage"]) ?? text(receipt?.["errorReason"]);
  if (said !== undefined) {
    await response.body?.cancel();
    return said;
  }
  const body = await readAtMost(response, LARGEST_REASON);
  if (body === undefined) return undefined;
  try {
    const read: unknown = JSON.parse(new TextDecoder().decode(body));
    return isObject(read) ? (text(read["reason"]) ?? text(read["error"])) : undefined;
  } catch {
    return undefined;
  }
}

const WORDS = new Set<string>(["not-taken", "seller-refused", "still-working", "proof-needed", "stopped", "settled", "ended"]);

/**
 * What a seller's answer to a payment says. A seller that sends `LCP-Outcome` says it plainly. For one that does not,
 * x402's own answer is read, and whatever is not plain is `still-working`. A failure is plain only for a payment sent
 * exactly once: to one sent again, the first may be the reason for it.
 */
export async function readAnswer(response: Response, h: string, sentOnce: boolean): Promise<AnswerRead> {
  const word = response.headers.get(TABLE.header);
  const receipt = look(response.headers.get(PAYMENT_RESPONSE));
  const transaction = text(receipt?.["transaction"]);
  const network = text(receipt?.["network"]);
  const landed = { ...(transaction === undefined ? {} : { transaction }), ...(network === undefined ? {} : { network }) };
  const again = readOffer(response);
  const offer = again.is === "offer" && writeHashHex(again.h) === h ? { offer: again.offer } : {};
  const withReason = async (row: AnswerRead["row"], otherwise?: string): Promise<AnswerRead> => {
    const reason = (await reasonOf(response, receipt)) ?? otherwise;
    return { row, ...(reason === undefined ? {} : { reason }), ...offer };
  };

  if (word !== null) {
    if (!WORDS.has(word)) return withReason("still-working", `the seller's ${TABLE.header} is a word this package does not know: ${word}`);
    if (word === "seller-refused") return { row: word };
    if (word !== "settled") return withReason(word as AnswerRead["row"]);
    return { row: word, ...landed, goods: response.status === 410 ? "gone" : response.status === 503 ? "not-ready" : "here" };
  }
  if (receipt?.["success"] === true) return { row: "settled", ...landed, goods: "here" };
  const failed = response.status === 402 && receipt?.["success"] === false;
  if (failed && sentOnce && transaction === undefined && receipt["errorReason"] !== "settlement_pending") {
    return withReason("offer" in offer ? "not-taken" : "ended");
  }
  return withReason("still-working", `the seller answered ${response.status}`);
}

export const x402: PaymentProtocol = {
  name: "x402",
  asksForPayment: (response) => response.status === 402,
  readOffer,
  options: readOptions,
  sign: signPayment,
  usableSeconds: (offer, option) => requirementOf(offer, option).maxTimeoutSeconds,
  present: presentPayment,
  readAnswer,
  currency: ({ asset, network }) => {
    const known = findDefaultAsset(asset, network as `${string}:${string}`);
    return known === undefined ? undefined : { currency: known.symbol ?? known.name, decimals: known.decimals };
  },
};

