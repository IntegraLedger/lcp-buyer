import type { Option, Signed, Signer } from "./types.js";

/** What a seller's request for payment says of an agreement. */
export type OfferRead =
  | { is: "no-agreement" }
  | { is: "broken"; reason: string }
  | { is: "not-for-us"; reason: string }
  | { is: "offer"; h: Uint8Array; legalContextUrl: string; offer: unknown };

/** What a protocol's own answer to a payment says, whatever the seller says beside it. */
export interface Receipt {
  /** `taken` and `refused` only where the protocol says it plainly: a payment that is merely slow is neither. */
  payment?: "taken" | "refused";
  transaction?: string;
  network?: string;
  reason?: string;
}

/**
 * One payment protocol: how an offer is read, a payment is signed, and a receipt is understood. The flow knows nothing
 * of any protocol or rail but this. A payment may be added only where one signer's H can be paid once, because the flow
 * sends the same payment again whenever an answer is lost.
 */
export interface PaymentProtocol {
  name: string;
  readOffer(response: Response): OfferRead;
  /** The ways to pay that can be used, in the seller's order, and why each of the others cannot. */
  options(offer: unknown): { usable: Option[]; unusable: string[] };
  /** How long the offer lets a signature be used, in seconds. */
  usableSeconds(offer: unknown, option: Option): number;
  /** Signs a payment that carries H, usable until `until`, reads H back from it, and gives what presents it. */
  sign(signer: Signer, offer: unknown, option: Option, h: Uint8Array, until: Date): Promise<Signed>;
  readReceipt(response: Response): Receipt;
}

export const sameOption = (a: Option, b: Option): boolean =>
  a.network === b.network &&
  a.asset.toLowerCase() === b.asset.toLowerCase() &&
  a.amount === b.amount &&
  a.payTo.toLowerCase() === b.payTo.toLowerCase() &&
  a.agreesOnly === b.agreesOnly;
