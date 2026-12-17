import type { TABLE } from "./shared.js";

export type Hex = `0x${string}`;

/** The buyer's own signer: it signs EIP-712 typed data, and the package never sees a key. A viem account is one. */
export interface Signer {
  address: Hex;
  // The typed data's shape is the caller's; a signer takes any.
  signTypedData(typedData: any): Promise<Hex>;
}

/** A row of the table the package shares with the seller's side. */
export type Row = keyof typeof TABLE.outcomes;
export type Addition = keyof typeof TABLE.additions;
export type Outcome = (typeof TABLE.outcomes)[Row]["outcome"];

/**
 * What is known of the money. `not-moved`: nothing was signed. `not-taken`: the seller says it did not take the
 * payment. `may-have-moved`: not known. `moved`: the seller says the sale settled.
 */
export type Money = "not-moved" | "not-taken" | "may-have-moved" | "moved";

/** A request as it is sent to the seller, for the ask and again with the payment. */
export interface StoredRequest {
  method: string;
  url: string;
  headers: [string, string][];
  /** Standard base64, or null when there is no body. */
  body: string | null;
}

export interface Agreement {
  /** The link it was fetched from. */
  url: string;
  /** The exact bytes whose SHA-256 is H. */
  bytes: Uint8Array;
  /** The same bytes as text, only when they are valid UTF-8. */
  text?: string;
}

export interface Price {
  /** In the token's smallest unit. */
  amount: string;
  /** The token, as the network names it. */
  asset: string;
  network: string;
  /** Only for a token x402 itself lists on that network: the seller's own name for a token proves nothing. */
  currency?: string;
  /** The amount in that currency, such as `0.01 USDC`. */
  text?: string;
}

/** One way to pay, of those the seller offers. */
export interface Option {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
}

/** Which of the seller's ways to pay to use. */
export interface Preference {
  /** The networks allowed, most wanted first. Every network, in the seller's order, when absent. */
  networks?: string[];
  /** The tokens allowed, most wanted first. Every token when absent. */
  tokens?: string[];
  /** Chooses one of the usable options, or none. It is asked after `networks` and `tokens` have been applied. */
  choose?: (options: Option[]) => Option | undefined;
}

export interface SignedPayment extends Option {
  signer: string;
  /** When the signature stops being usable, in UTC. */
  until: string;
  /** The payment in its protocol's own form. */
  message: unknown;
}

/**
 * One purchase, as plain JSON: the request, the agreement, the offer, and the signed payment once there is one. It can
 * be kept anywhere and given back to `accept` or `continue`. It holds the request's own headers, so keep it private.
 */
export interface PurchaseRecord {
  version: 1;
  protocol: string;
  h: string;
  /** What was asked for, before any redirect. */
  asked: { method: string; url: string; body: string | null };
  /** The request as it reached the address that answered. */
  request: StoredRequest;
  agreement: { url: string; bytes: string };
  /** The seller's offer in its protocol's own form. */
  offer: unknown;
  option: Option;
  payment?: SignedPayment;
}

export interface Unfinished {
  h: string;
  outcome: "still-working" | "stopped";
  until: string;
}

interface Common {
  money: Money;
  /** What can be done now, in the package's own words. */
  next: string;
  /** What the seller's side said. It is the seller's text. */
  reason?: string;
}

/** Earlier purchases of the same thing (method, address and body) that are in hand or stopped. */
interface FromAsk extends Common {
  unfinished: Unfinished[];
}

export interface NoPaymentNeeded extends FromAsk {
  outcome: "no-payment-needed";
  response: Response;
}
export interface NoAgreement extends FromAsk {
  outcome: "no-agreement";
  /** The seller's answer as it came, for a developer's ordinary payment client. */
  response: Response;
}
export interface AskDeclined extends FromAsk {
  outcome: "seller-declined";
  response: Response;
}
export interface AgreementOffered extends FromAsk {
  outcome: "agreement-offered";
  offer: "open";
  h: string;
  agreement: Agreement;
  price: Price;
  /** The seller's account the payment goes to. */
  payTo: string;
  /** The address that answered, which after a redirect is not the one asked. */
  answeredBy: string;
  /** This purchase as plain JSON, for an agent that accepts it from another process. */
  record: PurchaseRecord;
}
export interface HashMismatch extends FromAsk {
  outcome: "hash-mismatch";
  h: string;
  /** The hash of what the seller's link gave. */
  found: string;
}
export interface AgreementUnavailable extends FromAsk {
  outcome: "agreement-unavailable";
  reason: string;
}
export interface CannotPay extends FromAsk {
  outcome: "cannot-pay";
  reason: string;
}
export type Asked = NoPaymentNeeded | NoAgreement | AskDeclined | AgreementOffered | HashMismatch | AgreementUnavailable | CannotPay;

interface FromPayment extends Common {
  h: string;
  /** When the signature stops being usable, in UTC. */
  until: string;
}
export interface Bought extends FromPayment {
  outcome: "bought";
  /** `here`: the goods are `response`. `gone`: the seller no longer keeps them. `not-ready`: not released yet. */
  goods: "here" | "gone" | "not-ready";
  /** The seller's answer as it came. A redirect is not followed. */
  response: Response;
  agreement: Agreement;
  /** The transaction the seller names, and its network. */
  transaction?: string;
  network?: string;
}
export interface PaymentNotAccepted extends FromPayment {
  outcome: "payment-not-accepted";
  /** `open`: the same agreement can be accepted again. `ended`: ask again for a new one. */
  offer: "open" | "ended";
}
export interface PaymentDeclined extends FromPayment {
  outcome: "seller-declined";
  offer: "open";
  response: Response;
}
export interface StillWorking extends FromPayment {
  outcome: "still-working";
}
export interface Stopped extends FromPayment {
  outcome: "stopped";
}
export type Paid = Bought | PaymentNotAccepted | PaymentDeclined | StillWorking | Stopped;
