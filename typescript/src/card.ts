// The payment a seller asks for once an agreement stands, and that no public ledger shows: by card, or in another way
// that MPP carries. Its credential is made by the developer's own payment client, and this package never sees a card
// number.
import { canonicalJson } from "@integraledger/lcp-core";
import {
  HEADERS,
  decodeCredentialHeader,
  encodeChallengeHeader,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import { challengesIn, termsIn } from "./challenges.js";
import { failed } from "./errors.js";
import { answeredAt } from "./http.js";
import { isWhole, nameOf } from "./prices.js";
import { UNDER_AGREEMENT_HEADER, digestOfCredential, signUnderAgreement } from "./signatures.js";
import type { Prover } from "./ledger.js";
import type { Agreement, Price, PurchaseRecord, Signed } from "./types.js";
import { given, isObject, textIn } from "./values.js";

/**
 * Makes the payment that was accepted, and does not send it. It is given the seller's request as the 402 a payment
 * client takes, with the seller's address and with that one request in it, and gives back the MPP credential, as the
 * value of its header.
 *
 * **It must never pay by itself.** The seller collects what the credential stands for. A client that moves the money
 * and gives back a receipt would have paid before this package knows of it, and would pay again after a failure.
 *
 * What it throws ends the call, and nothing is sent.
 */
export type Card = (asked: Response, purchase: { h: string; price: Price; agreement: Agreement }) => Promise<string>;

/** When a challenge ends, or undefined when it does not say. */
const expiryOf = ({ expires }: Challenge): number | undefined => {
  const at = Date.parse(expires ?? "");
  return Number.isNaN(at) ? undefined : at;
};

/** A challenge as a price, or undefined when it asks for no whole amount in a currency. */
function priceOf(challenge: Challenge): Price | undefined {
  const { method, intent, realm } = challenge;
  try {
    const terms = termsIn(challenge);
    if (terms === undefined || !isWhole(terms.amount)) return undefined;
    const { amount, currency, header, request } = terms;
    const { recipient, methodDetails } = request;
    // A processor's account is whom a payment client pays, whatever name stands beside it.
    const to = (isObject(methodDetails) ? textIn(methodDetails["networkId"]) : undefined) ?? textIn(recipient);
    // Without the challenge's own id and end, which are new each time it is asked.
    const id = nameOf({ protocol: "mpp", method, intent, realm, request });
    return { id, amount, currency, ...given({ to }), method, intent, agreesOnly: false, header, request };
  } catch {
    return undefined;
  }
}

/**
 * What a seller asks for in its answer to an agreement. It may ask for nothing that can be read here. `now` is the
 * present time in milliseconds, for a seller that does not say when it answered.
 */
export function readAsks(
  response: Response,
  now = Date.now(),
): { asks: NonNullable<PurchaseRecord["asks"]>; prices: Price[] } {
  const at = answeredAt(response, now);
  const asked = challengesIn(response).challenges.flatMap((challenge) => {
    const price = priceOf(challenge);
    const end = expiryOf(challenge);
    const seconds = end === undefined ? undefined : Math.floor((end - at) / 1000);
    return price === undefined ? [] : [{ challenge, price: { ...price, ...given({ seconds }) } }];
  });
  const first = Math.min(...asked.map(({ challenge }) => expiryOf(challenge) ?? Infinity));
  return {
    asks: {
      challenges: asked.map(({ challenge }) => encodeChallengeHeader(challenge)).join(", "),
      ...(Number.isFinite(first) ? { until: new Date(first).toISOString() } : {}),
    },
    prices: asked.map(({ price }) => price),
  };
}

/** The seller's request, as its own answer with its own address: payment clients rest their guards on that address. */
function answerWith(challenges: string, url: string): Response {
  const answer = new Response(null, { status: 402, headers: { [HEADERS.challenge]: challenges } });
  return Object.defineProperty(answer, "url", { value: url });
}

/** The prices of the challenges that a record keeps, each as it was shown but for how long it could be paid. */
export const pricesUnder = (challenges: string): Price[] =>
  challengesIn(answerWith(challenges, "")).challenges.flatMap((challenge) => priceOf(challenge) ?? []);

/** A challenge as it is echoed: a client may leave out its description, which is for display. */
const echoed = ({ description: _, ...challenge }: Challenge): string => canonicalJson(challenge);

/**
 * Has one price's payment made, holds it against what the seller asked for, and signs H together with it. `by` is the
 * account that signed the agreement.
 */
export async function payByCard(
  card: Card,
  by: { address: string; prover: Prover },
  record: PurchaseRecord,
  price: Price,
  agreement: Agreement,
): Promise<Signed> {
  const { h, asks, request } = record;
  const asked = challengesIn(answerWith(asks?.challenges ?? "", request.url)).challenges.find(
    (one) => priceOf(one)?.id === price.id,
  );
  if (asked === undefined) throw failed("disagree", "the seller does not ask for this price");
  const value = await card(answerWith(encodeChallengeHeader(asked), request.url), {
    h,
    price: structuredClone(price),
    agreement,
  });
  const credential = decodeCredentialHeader(value);
  if (echoed(credential.challenge) !== echoed(asked)) {
    throw failed(
      "disagree",
      "the payment that `card` gave is not for the price that was accepted, so nothing was sent",
    );
  }
  const end = expiryOf(asked);
  return {
    does: "pays-by-card",
    price,
    headers: {
      [price.header]: value,
      [UNDER_AGREEMENT_HEADER]: await signUnderAgreement(by.prover, h, digestOfCredential(credential)),
    },
    ...given({ until: end === undefined ? undefined : new Date(end).toISOString() }),
    signer: by.address,
  };
}
