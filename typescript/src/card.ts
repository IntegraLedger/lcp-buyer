// The payment a seller asks for once an agreement stands, and that no public ledger shows: by card, or in another way that
// MPP carries. Its credential is made by the developer's own payment client, and this package never sees a card number.
import { canonicalJson } from "@integraledger/lcp-core";
import {
  HEADERS,
  decodeCredentialHeader,
  decodeRequest,
  encodeChallengeHeader,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import { challengesIn } from "./challenges.js";
import { nameOf } from "./eip3009.js";
import { given, isObject, textIn } from "./http.js";
import { UNDER_AGREEMENT_HEADER, digestOfCredential, signUnderAgreement } from "./signatures.js";
import type { Agreement, Price, PurchaseRecord, Signed, Signer } from "./types.js";

/**
 * Makes the payment that was accepted, and does not send it. It is given the seller's request as the 402 a payment client
 * takes, with the seller's address and with that one request in it, and gives back the MPP credential, as the value of its
 * header.
 *
 * **It must never pay by itself.** The seller collects what the credential stands for. A client that moves the money and
 * gives back a receipt would have paid before this package knows of it, and would pay again after a failure.
 *
 * What it throws ends the call, and nothing is sent.
 */
export type Card = (asked: Response, purchase: { h: string; price: Price; agreement: Agreement }) => Promise<string>;

/** A challenge as a price, or undefined when it asks for no whole amount in a currency. */
function priceOf(challenge: Challenge): Price | undefined {
  const { method, intent, realm, header = HEADERS.credential } = challenge;
  try {
    const request = decodeRequest(challenge.request);
    const { amount, currency, recipient, methodDetails } = request;
    if (typeof amount !== "string" || !/^[0-9]+$/.test(amount) || typeof currency !== "string") return undefined;
    const to = textIn(recipient) ?? (isObject(methodDetails) ? textIn(methodDetails["networkId"]) : undefined);
    // Without the challenge's own id and end, which are new each time it is asked.
    const id = nameOf({ protocol: "mpp", method, intent, realm, request });
    return {
      id,
      amount,
      currency,
      ...given({ to }),
      method,
      intent,
      agreesOnly: false,
      header,
      request,
    };
  } catch {
    return undefined;
  }
}

/** What a seller asks for in its answer to an agreement. It may ask for nothing that can be read here. */
export function readAsks(response: Response): { asks: NonNullable<PurchaseRecord["asks"]>; prices: Price[] } {
  const asked = challengesIn(response).challenges.flatMap((challenge) => {
    const price = priceOf(challenge);
    return price === undefined ? [] : [{ challenge, price }];
  });
  const ends = asked.flatMap(({ challenge: { expires } }) => (expires === undefined ? [] : [Date.parse(expires)]));
  const first = Math.min(...ends.filter((at) => !Number.isNaN(at)));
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

/** A challenge as it is echoed: a client may leave out its description, which is for display. */
const echoed = ({ description: _, ...challenge }: Challenge): string => canonicalJson(challenge);

/** Has one price's payment made, holds it against what the seller asked for, and signs H together with it. */
export async function payByCard(
  card: Card,
  signer: Signer,
  record: PurchaseRecord,
  price: Price,
  agreement: Agreement,
): Promise<Signed> {
  const { h, asks, request, sent } = record;
  const asked = challengesIn(answerWith(asks?.challenges ?? "", request.url)).challenges.find(
    (one) => priceOf(one)?.id === price.id,
  );
  if (asked === undefined) throw new Error("the seller does not ask for this price");
  const value = await card(answerWith(encodeChallengeHeader(asked), request.url), { h, price, agreement });
  const credential = decodeCredentialHeader(value);
  if (echoed(credential.challenge) !== echoed(asked)) {
    throw new Error("the payment that `card` gave is not for the price that was accepted, so nothing was sent");
  }
  return {
    does: "pays-by-card",
    price,
    headers: {
      [price.header]: value,
      [UNDER_AGREEMENT_HEADER]: await signUnderAgreement(signer, h, digestOfCredential(credential)),
    },
    until: asked.expires ?? sent[0]!.until,
    signer: signer.address,
  };
}
