// A seller's 402, read in every protocol this package pays by, and the prices in it that this buyer pays.
import { failed } from "./errors.js";
import { mpp } from "./mpp.js";
import type { Payers } from "./payers.js";
import type { PaymentProtocol, PriceRead } from "./protocol.js";
import type { Json, Preference, Price, PurchaseRecord, Sent } from "./types.js";
import { x402 } from "./x402.js";

const PROTOCOLS: PaymentProtocol[] = [x402, mpp];

export function protocolNamed(name: string): PaymentProtocol {
  const found = PROTOCOLS.find((one) => one.name === name);
  if (found === undefined) throw failed("bad-form", `this version of the package does not pay by ${name}`);
  return found;
}

/** The protocol that something was sent in. What a seller asks for under an agreement, it asks for in MPP. */
export const protocolOf = ({ protocol }: PurchaseRecord, { does }: Sent): PaymentProtocol =>
  does === "pays-by-card" ? mpp : protocolNamed(protocol);

/**
 * The prices that a preference allows, most wanted first: by network, and then by token. One that pays comes before
 * one that only agrees. The one it chooses, if it chooses, is put first; when it chooses none there is none.
 */
export function wanted(prices: Price[], { networks, tokens, choose }: Preference): Price[] {
  const lower = tokens?.map((token) => token.toLowerCase());
  const place = (list: string[] | undefined, value: string) => (list === undefined ? 0 : list.indexOf(value));
  const allowed = prices
    .map((price) => ({
      price,
      network: place(networks, price.network ?? ""),
      token: place(lower, price.currency.toLowerCase()),
    }))
    .filter(({ network, token }) => network >= 0 && token >= 0)
    .sort(
      (a, b) => Number(a.price.agreesOnly) - Number(b.price.agreesOnly) || a.network - b.network || a.token - b.token,
    )
    .map(({ price }) => price);
  if (choose === undefined || allowed.length === 0) return allowed;
  const chosen = choose(structuredClone(allowed))?.id;
  const [first, others] = [allowed.filter(({ id }) => id === chosen), allowed.filter(({ id }) => id !== chosen)];
  return first.length === 0 ? [] : [...first, ...others];
}

/** What a seller's answer asks for, as this buyer can pay it. */
export type OfferedPrices =
  | { is: "no-agreement" }
  | { is: "broken"; reason: string }
  | { is: "cannot-pay"; reason: string }
  | { is: "offer"; protocol: PaymentProtocol; h: Uint8Array; legalContextUrl: string; offer: Json; prices: Price[] };

/** The prices that can be paid, of all that an offer has. */
export const payable = (read: PriceRead[]): Price[] =>
  read.flatMap(({ price, why }) => (price === undefined || why !== undefined ? [] : [price]));

/**
 * Reads a seller's request for payment, by the first protocol that has a price this buyer pays. `now` is the present
 * time in milliseconds, for a seller that does not say when it answered.
 */
export function readOffered(
  response: Response,
  payers: Payers,
  preference: Preference = {},
  now = Date.now(),
): OfferedPrices {
  const reasons: string[] = [];
  let broken: string | undefined;
  for (const protocol of PROTOCOLS) {
    const offered = protocol.readOffer(response, now);
    if (offered.is === "broken") broken ??= offered.reason;
    if (offered.is === "not-for-us") reasons.push(offered.reason);
    if (offered.is !== "offer") continue;
    const read = protocol.prices(offered.offer, payers);
    const prices = wanted(payable(read), preference);
    if (prices.length > 0) return { ...offered, protocol, prices };
    for (const { amount, network, currency } of payable(read))
      reasons.push(`${amount} of ${currency} on ${network} is left out by this agent's networks, tokens or choose`);
    reasons.push(...read.flatMap(({ why }) => why ?? []));
  }
  if (reasons.length > 0) return { is: "cannot-pay", reason: reasons.join("; ") };
  return broken === undefined ? { is: "no-agreement" } : { is: "broken", reason: broken };
}
