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
  SCHEME,
  decodeChallengeHeader,
  decodeOpaque,
  decodeRequest,
  encodeCredentialHeader,
  readChallenge,
  readCredential,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import { signAct, whyNot } from "./eip3009.js";
import { isObject, jsonIn, messageOf, textIn, type Json } from "./http.js";
import { sameOption, type PaymentProtocol } from "./protocol.js";
import type { Option } from "./types.js";

const RECEIPT = "Payment-Receipt";
/** How long a signature is made for when a challenge does not say when it ends, in seconds. */
const NO_EXPIRY = 300;

/** The parts of a header's value between the commas that stand outside a quoted string. */
function parts(value: string): string[] {
  const found: string[] = [];
  let quoted = false;
  let from = 0;
  for (let at = 0; at < value.length; at++) {
    const c = value[at];
    if (quoted && c === "\\") at++;
    else if (c === '"') quoted = !quoted;
    else if (c === "," && !quoted) {
      found.push(value.slice(from, at));
      from = at + 1;
    }
  }
  found.push(value.slice(from));
  return found.map((part) => part.trim()).filter((part) => part !== "");
}

/**
 * Every Payment challenge of an answer, in the seller's order. One header can hold several challenges, of several schemes
 * (RFC 9110, section 11.6.1). One that cannot be read asks for nothing here.
 */
export function challengesIn(response: Response): Challenge[] {
  const written: string[] = [];
  for (const part of parts(response.headers.get(HEADERS.challenge) ?? "")) {
    // A part that is not `name=…` begins with a scheme, and so begins a challenge.
    const goesOn = written.length > 0 && /^[!#$%&'*+.^_`|~\w-]+\s*=/.test(part);
    if (goesOn) written.push(`${written.pop()}, ${part}`);
    else written.push(part);
  }
  return written.flatMap((one) => {
    if (!one.toLowerCase().startsWith(`${SCHEME.toLowerCase()} `)) return [];
    try {
      return [decodeChallengeHeader(one)];
    } catch {
      return [];
    }
  });
}

/** Whether a challenge has any legal context, whole or broken. An `opaque` that is no map of strings is the seller's own. */
function hasLegalContext({ opaque }: Challenge): boolean {
  if (opaque === undefined) return false;
  try {
    const map = decodeOpaque(opaque);
    return Object.values(PLACES.opaque).some((name) => name in map);
  } catch {
    return false;
  }
}

/** The challenges that carry H, and when the seller answered: a challenge ends at a time, and an offer is read first. */
interface Offer {
  challenges: Challenge[];
  at: string;
}
const offerOf = (offer: unknown) => offer as Offer;

/** One challenge as this package can pay it. */
interface Payable {
  challenge: Challenge;
  request: Json;
  role: Role;
  chainId: number;
  option: Option;
}

/** Reads a challenge as one to pay, or gives why it cannot be paid here. */
function payable(challenge: Challenge): Payable | string {
  const { method, intent, id, realm } = challenge;
  if (method !== METHOD || intent !== INTENT) return `the intent ${intent} is not one this package pays`;
  try {
    const request = decodeRequest(challenge.request);
    const { amount, currency: asset, recipient: payTo, chainId } = readTerms(request);
    const why = whyNot({ amount, asset, payTo });
    if (why !== undefined) return why;
    domainFromRequest(request);
    const types: unknown = isObject(request["methodDetails"]) ? request["methodDetails"]["credentialTypes"] : undefined;
    if (Array.isArray(types) && !types.includes(CREDENTIAL_TYPE))
      return `it takes no ${CREDENTIAL_TYPE}, which carries H`;
    // The nonce is made from the challenge's id and realm: only an id and a realm made from H give one that shows it.
    const { hash } = readChallenge(challenge);
    const role = (["charge", "agreement"] as const).find((one) => {
      const made = bindingOf(hash, one, chainId, asset);
      return made.id === id && made.realm === realm;
    });
    if (role === undefined) return "its id and realm are not made from H, so a payment would not carry H";
    const option = { network: `eip155:${chainId}`, asset, amount, payTo, agreesOnly: role === "agreement" };
    return { challenge, request, role, chainId, option };
  } catch (error) {
    return messageOf(error);
  }
}

function payableFor(offer: unknown, option: Option): Payable {
  for (const challenge of offerOf(offer).challenges) {
    const one = payable(challenge);
    if (typeof one !== "string" && sameOption(one.option, option)) return one;
  }
  throw new Error("the seller's offer has no such way to pay");
}

export const mpp: PaymentProtocol = {
  name: "mpp",

  readOffer(response) {
    const challenges = challengesIn(response).filter(hasLegalContext);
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

  options(offer) {
    const usable: Option[] = [];
    const unusable: string[] = [];
    for (const challenge of offerOf(offer).challenges) {
      const one = payable(challenge);
      if (typeof one === "string") unusable.push(`${challenge.method}: ${one}`);
      else usable.push(one.option);
    }
    return { usable, unusable };
  },

  usableSeconds(offer, option) {
    const { expires } = payableFor(offer, option).challenge;
    return expires === undefined ? NO_EXPIRY : Math.floor((Date.parse(expires) - Date.parse(offerOf(offer).at)) / 1000);
  },

  async sign(signer, offer, option, h, until) {
    const { challenge, request, role, chainId } = payableFor(offer, option);
    const nonce = readHashHex(nonceFor(h, role, chainId, option.asset));
    const act = await signAct(signer, domainFromRequest(request), option, nonce, until);
    const source = `did:pkh:${option.network}:${signer.address}`;
    const credential = { challenge, payload: payloadFromSignedAct(act, request), source };
    if (!hashesEqual(readCredential(credential).hash, h)) throw new Error("the payment does not name H");
    return {
      does: option.agreesOnly ? "agrees" : "pays",
      headers: { [challenge.header ?? HEADERS.credential]: encodeCredentialHeader(credential) },
      until: until.toISOString(),
      signer: signer.address,
      network: option.network,
      asset: option.asset,
    };
  },

  /**
   * A receipt is a success. MPP has no answer that says plainly that a payment was not taken: a slow processor is
   * sometimes answered as a refusal.
   */
  readReceipt(response) {
    const receipt = jsonIn(response.headers.get(RECEIPT), "base64url");
    const transaction = textIn(receipt?.["reference"]);
    return {
      ...(response.ok && receipt?.["status"] === "success" ? { payment: "taken" } : {}),
      ...(transaction === undefined ? {} : { transaction }),
    };
  },
};
