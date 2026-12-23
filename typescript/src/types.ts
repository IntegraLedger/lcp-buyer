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

/**
 * What is known of the money. `not-moved`: nothing that moves money was signed. `not-taken`: the seller says it did not
 * take the payment. `may-have-moved`: not known. `moved`: the seller says the sale settled.
 */
export type Money = "not-moved" | "not-taken" | "may-have-moved" | "moved";

export interface Agreement {
  /** The link it was fetched from. */
  url: string;
  /** The exact bytes whose SHA-256 is H. */
  bytes: Uint8Array;
  /** The same bytes as text, only when they are valid UTF-8. */
  text?: string;
}

/** One way to pay on a public ledger, of those the seller offers. */
export interface Option {
  network: string;
  asset: string;
  /** In the token's smallest unit. */
  amount: string;
  payTo: string;
  /** It pays nothing and makes the agreement alone. The seller asks for its payment once the agreement stands. */
  agreesOnly: boolean;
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

/** What a seller asks for once an agreement stands, as it writes it: `500` and `usd` are 5.00 US dollars. */
export interface CardPrice {
  /** In the currency's smallest unit. */
  amount: string;
  currency: string;
  /** The payment method, by MPP's name for it, such as `stripe`. */
  method: string;
}

/** A seller's request for its payment once an agreement stands: MPP's challenges, as one header holds them. */
export interface Asks {
  challenges: string;
  prices: CardPrice[];
  /** When the first of them ends, in UTC. */
  until?: string;
}

/** A transaction on a public ledger, as the seller names it. */
export interface Landed {
  transaction: string;
  network: string;
}

/** A request as it is sent to the seller, for the ask and again with the payment. */
export interface StoredRequest {
  method: string;
  url: string;
  headers: [string, string][];
  /** Standard base64, or null when there is no body. */
  body: string | null;
}

/** Something signed and ready to be sent, or sent already: the headers that present it. */
export interface Signed {
  /** What it does: pays on a public ledger, makes the agreement alone, or pays by card under an agreement. */
  does: "pays" | "agrees" | "pays-by-card";
  headers: Record<string, string>;
  /** When it stops being usable, in UTC. */
  until: string;
  signer: string;
  /** On a public ledger: the network and the token it stands on. */
  network?: string;
  asset?: string;
}

/**
 * One purchase, as plain JSON: the request, the agreement, the offer, and what has been signed. It can be kept anywhere
 * and given back to `accept` or `continue`. It holds the request's own headers, so keep it private.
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
  /** The seller's offer in its protocol's own form, and the way to pay that was taken. */
  offer: unknown;
  option: Option;
  /** What was signed last. */
  signed?: Signed;
  /** Once the seller has said that the agreement stands: what made it, where it is, and what the seller asks for. */
  agreed?: { signed: Signed; asks: Asks; agreedIn?: Landed };
}

export interface Unfinished {
  h: string;
  outcome: "still-working" | "stopped";
  until: string;
}

interface Told {
  money: Money;
  /** What can be done now, in the package's own words. */
  next: string;
  /** What the seller's side said. It is the seller's text. */
  reason?: string;
}

interface FromAsk extends Told {
  /** Earlier purchases of the same thing (method, address and body) that are in hand or stopped. */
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
/** What `ask` gives. */
export type Asked =
  NoPaymentNeeded | NoAgreement | AskDeclined | AgreementOffered | HashMismatch | AgreementUnavailable | CannotPay;

interface FromAccept extends Told {
  h: string;
  agreement: Agreement;
  /** When what was signed last stops being usable, in UTC. */
  until: string;
  /** Where the agreement stands, once it was made before the payment. */
  agreedIn?: Landed;
}
export interface Agreed extends FromAccept {
  outcome: "agreed";
  offer: "open";
  /** What the seller asks for now, one for each way to pay. Empty when it asks for nothing here. */
  prices: CardPrice[];
}
export interface Bought extends FromAccept {
  outcome: "bought";
  /** `here`: the goods are `response`. `gone`: the seller no longer keeps them. `not-ready`: not released yet. */
  goods: "here" | "gone" | "not-ready";
  /** The seller's answer as it came. A redirect is not followed. */
  response: Response;
  /** Where a payment on a public ledger stands. */
  paidIn?: Landed;
  /** The seller's name for a payment that no public ledger shows. */
  reference?: string;
}
export interface PaymentNotAccepted extends FromAccept {
  outcome: "payment-not-accepted";
  /** `open`: the same agreement can be accepted again. `ended`: ask again for a new one. */
  offer: "open" | "ended";
}
export interface PaymentDeclined extends FromAccept {
  outcome: "seller-declined";
  offer: "open";
  response: Response;
}
export interface StillWorking extends FromAccept {
  outcome: "still-working";
}
export interface Stopped extends FromAccept {
  outcome: "stopped";
}
/** What `accept` and `continue` give. */
export type Accepted = Agreed | Bought | PaymentNotAccepted | PaymentDeclined | StillWorking | Stopped;
