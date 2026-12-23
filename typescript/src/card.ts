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
import { challengesIn } from "./mpp.js";
import { UNDER_AGREEMENT_HEADER, digestOfCredential, signUnderAgreement } from "./signatures.js";
import type { Agreement, Asks, CardPrice, Signed, Signer } from "./types.js";

/**
 * Pays what a seller asks for once an agreement stands. It is given the seller's request, as the 402 a payment client
 * takes, and gives back the MPP credential, as the value of its header. What it throws ends the call: nothing is sent.
 */
export type Card = (
  asked: Response,
  purchase: { h: string; prices: CardPrice[]; agreement: Agreement },
) => Promise<string>;

function priceOf({ method, request }: Challenge): CardPrice | undefined {
  try {
    const { amount, currency } = decodeRequest(request);
    return typeof amount === "string" && typeof currency === "string" ? { amount, currency, method } : undefined;
  } catch {
    return undefined;
  }
}

/** What a seller asks for in its answer to an agreement. It may ask for nothing here. */
export function readAsks(response: Response): Asks {
  const asked = challengesIn(response).filter((one) => priceOf(one) !== undefined);
  const ends = asked.flatMap(({ expires }) => (expires === undefined ? [] : [Date.parse(expires)]));
  const first = Math.min(...ends.filter((at) => !Number.isNaN(at)));
  return {
    challenges: asked.map(encodeChallengeHeader).join(", "),
    prices: asked.map((one) => priceOf(one)!),
    ...(Number.isFinite(first) ? { until: new Date(first).toISOString() } : {}),
  };
}

/** Whether every price asked for now is one that was asked for before. */
export const samePrices = (now: Asks, before: Asks): boolean =>
  now.prices.every((a) =>
    before.prices.some((b) => a.amount === b.amount && a.currency === b.currency && a.method === b.method),
  );

/** A challenge as it is echoed: a client may leave out its description, which is for display. */
const echoed = ({ description: _, ...challenge }: Challenge): string => canonicalJson(challenge);

/** Has the payment made, holds it against what the seller asked for, and signs H together with it. */
export async function payByCard(
  card: Card,
  signer: Signer,
  h: string,
  agreement: Agreement,
  asks: Asks,
  until: string,
): Promise<Signed> {
  const again = () => new Response(null, { status: 402, headers: { [HEADERS.challenge]: asks.challenges } });
  const value = await card(again(), { h, prices: asks.prices, agreement });
  const credential = decodeCredentialHeader(value);
  const asked = challengesIn(again()).find((one) => echoed(one) === echoed(credential.challenge));
  if (asked === undefined)
    throw new Error("the payment that `card` gave is for none of the seller's requests, so nothing was sent");
  return {
    does: "pays-by-card",
    headers: {
      [asked.header ?? HEADERS.credential]: value,
      [UNDER_AGREEMENT_HEADER]: await signUnderAgreement(signer, h, digestOfCredential(credential)),
    },
    until: asked.expires ?? until,
    signer: signer.address,
  };
}
