import type { Option, Row, SignedPayment, Signer } from "./types.js";

/** What a seller's request for payment says of an agreement. */
export type OfferRead =
  | { is: "no-agreement" }
  | { is: "broken"; reason: string }
  | { is: "not-for-us"; reason: string }
  | { is: "offer"; h: Uint8Array; legalContextUrl: string; offer: unknown };

/** What a seller's answer to a payment says. `row` is the row of the shared table. */
export interface AnswerRead {
  row: Extract<Row, "not-taken" | "seller-refused" | "still-working" | "proof-needed" | "stopped" | "settled" | "ended">;
  reason?: string;
  transaction?: string;
  network?: string;
  goods?: "here" | "gone" | "not-ready";
  /** The seller's offer for the same H, when the answer brings it again. */
  offer?: unknown;
}

/**
 * One payment protocol: how an offer is read, a payment is signed and sent, and an answer is understood. The flow knows
 * nothing of any protocol or rail but this. A payment may be added only where one signer's H can be paid once, because
 * the flow sends the same payment again whenever an answer is lost.
 */
export interface PaymentProtocol {
  name: string;
  /** Whether a seller's answer is this protocol's request for payment. */
  asksForPayment(response: Response): boolean;
  readOffer(response: Response): OfferRead;
  /** The ways to pay that can be used, in the seller's order, and why each of the others cannot. */
  options(offer: unknown): { usable: Option[]; unusable: string[] };
  /** Signs a payment that carries H, usable until `until`, and reads H back from it. */
  sign(signer: Signer, offer: unknown, option: Option, h: Uint8Array, until: Date): Promise<SignedPayment>;
  /** How long the offer lets a signature be used, in seconds. */
  usableSeconds(offer: unknown, option: Option): number;
  /** The headers that present a payment. */
  present(payment: SignedPayment): Record<string, string>;
  /** `sentOnce`: this payment has been sent exactly once. */
  readAnswer(response: Response, h: string, sentOnce: boolean): Promise<AnswerRead>;
  /** The currency and decimals of a token, when the protocol itself lists it. */
  currency(option: Option): { currency: string; decimals: number } | undefined;
}
