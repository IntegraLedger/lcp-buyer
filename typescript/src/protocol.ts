// What the flow asks of a payment protocol: x402.ts and mpp.ts each are one.
import type { Life } from "./ledger.js";
import type { Payers } from "./payers.js";
import type { Json, Price, Signed } from "./types.js";

/** What a seller's request for payment says of an agreement. */
export type OfferRead =
  | { is: "no-agreement" }
  | { is: "broken"; reason: string }
  | { is: "not-for-us"; reason: string }
  | { is: "offer"; h: Uint8Array; legalContextUrl: string; offer: Json };

/** What a protocol's own receipt says of a payment, whatever the seller says beside it. */
export interface Receipt {
  /** Only where it says so plainly: a payment that is merely slow is neither. */
  payment?: "taken" | "refused";
  reference?: string;
  network?: string;
  reason?: string;
}

/**
 * One way to pay in an offer. `why` says that it cannot be paid here. Then `price` is there only where it can be read
 * all the same: this buyer has no account on its ledger, and a record of it may come from one that has.
 */
export interface PriceRead {
  price?: Price;
  why?: string;
}

/**
 * One payment protocol: how an offer is read, a payment is signed, and a receipt is understood. Of a protocol the
 * flow knows no more than this, and what card.ts has of a card's payment by MPP. A way to pay may be added only where
 * one signer's H can be paid once, or where the package signs one payment for one H, and never a second: the flow
 * sends the same payment again whenever an answer is lost.
 */
export interface PaymentProtocol {
  name: string;
  /** `now` is the present time in milliseconds, for a seller that does not say when it answered. */
  readOffer(response: Response, now: number): OfferRead;
  /** Every way to pay, in the seller's order. */
  prices(offer: unknown, by: Payers): PriceRead[];
  /**
   * Prepares a payment that carries H. What it gives signs that payment, reads H back from it, and gives what
   * presents it. The signer is asked for nothing before.
   */
  prepare(by: Payers, offer: unknown, price: Price, h: Uint8Array, life: Life): Promise<() => Promise<Signed>>;
  readReceipt(response: Response): Receipt;
}
