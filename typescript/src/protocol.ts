import type { Json, Price, Signed, Signer } from "./types.js";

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
 * One payment protocol: how an offer is read, a payment is signed, and a receipt is understood. The flow knows nothing
 * of any protocol or ledger but this. A payment may be added only where one signer's H can be paid once, because the flow
 * sends the same payment again whenever an answer is lost.
 */
export interface PaymentProtocol {
  name: string;
  /** `now` is the present time in milliseconds, for a seller that does not say when it answered. */
  readOffer(response: Response, now: number): OfferRead;
  /** The prices that can be paid here, in the seller's order, and why each of the others cannot. */
  prices(offer: unknown): { payable: Price[]; unpayable: string[] };
  /** Signs a payment that carries H, usable until `until`, reads H back from it, and gives what presents it. */
  sign(signer: Signer, offer: unknown, price: Price, h: Uint8Array, until: Date): Promise<Signed>;
  readReceipt(response: Response): Receipt;
}
