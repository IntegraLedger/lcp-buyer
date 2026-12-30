// What a developer meets: a price, a purchase's record, and all that `ask` and `accept` give.
import type { TABLE } from "./shared.js";

export type Hex = `0x${string}`;
export type Json = Record<string, unknown>;

/** The buyer's own signer: it signs EIP-712 typed data, and the package never sees a key. A viem account is one. */
export interface Signer {
  address: Hex;
  /** `smart`: the account is a contract, and says itself on its ledger whether a signature is its own. */
  type?: string;
  // Each library's signer has a type of its own for the typed data, and all of them fit here.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  signTypedData(typedData: any): Promise<Hex>;
}

/** What a seller can say of a sale, in the header `LCP-Outcome`. */
export type Word = keyof typeof TABLE.payment;
/** A sentence that `next` is put together from. */
export type Sentence = keyof typeof TABLE.sentences;

/**
 * What is known of the money. `not-moved`: nothing that moves money was sent. `not-taken`: the seller says that it
 * did not take what was sent. `may-have-moved`: not known. `moved`: the seller says that it was paid, and nothing
 * said later undoes it.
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

/**
 * One way to pay that a seller asks for, on a public ledger or by card. All of it is the seller's text but `id` and
 * `text`.
 */
export interface Price {
  /** Names it, for `pays`: a hash of the seller's whole request, but for what changes each time it is asked. */
  id: string;
  /** In the smallest unit of the token or the currency: `500` and `usd` are 5.00 US dollars. */
  amount: string;
  /** The token's address, or the currency. */
  currency: string;
  /**
   * The amount in words, such as `0.01 USDC`. Only for a token x402 itself lists: a seller's name for a token proves
   * nothing.
   */
  text?: string;
  /** Whom it pays: the account on the ledger, or the seller's name at its processor. */
  to?: string;
  /** The ledger it stands on. */
  network?: string;
  /** The payment method, by MPP's name for it, such as `stripe`. */
  method?: string;
  /** `charge` for one payment. Anything else, such as `subscription`, is explained by `request`. */
  intent: string;
  /**
   * How long a payment of it can be used, in seconds. A card's is the seller's request to end; a signature never
   * lives longer.
   */
  seconds?: number;
  /**
   * It makes the agreement alone. The seller asks for its payment once the agreement stands. `amount` is `0`, or the
   * least that a ledger moves where it cannot move nothing.
   */
  agreesOnly: boolean;
  /** The header that carries the payment. */
  header: string;
  /** The seller's whole request, as it wrote it. */
  request: Json;
}

/** Which of a seller's prices this buyer pays. */
export interface Preference {
  /** The networks allowed, most wanted first. Every network, in the seller's order, when absent. */
  networks?: string[];
  /** The tokens allowed, most wanted first. Every token when absent. */
  tokens?: string[];
  /** Chooses the price that `ask` shows first, or none. It is given what `networks` and `tokens` allow. */
  choose?: (prices: Price[]) => Price | undefined;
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

/** Until when something signed can be used, by whoever holds it. */
export interface Usable {
  /** That time, in UTC. Absent where nothing can be used, and for a card whose request does not say. */
  until?: string;
  /** Whether that time is an estimate, for a ledger that goes by no clock. That it is over proves nothing. */
  untilIsEstimated?: boolean;
}

/** Something signed: the headers that present it. `until` is when it stops being usable. */
export interface Signed extends Usable {
  /** It makes the agreement alone, pays on a public ledger, or pays by card under an agreement. */
  does: "agrees" | "pays" | "pays-by-card";
  price: Price;
  headers: Record<string, string>;
  signer: string;
}

/** Something signed and sent, and what became of it. Facts alone. */
export interface Sent extends Signed {
  /** Its last sending has had no answer. It is so from the moment it is saved, for a program can end in between. */
  unanswered: boolean;
  /** Once so, always so: a sending had no answer, or the seller said that it had the payment in hand. */
  inHand: boolean;
  /** The seller's last word on it. `settled` is never written over. */
  word?: Word;
  /** The seller's name for it: a transaction, or a card's payment. */
  reference?: string;
  /** The network of the transaction. */
  network?: string;
  /**
   * Of an agreement alone: the seller's word on a payment under it that this record does not hold, such as one that
   * another process made. It begins when the seller says `off-chain`, and ends with `settled` or `not-taken`.
   */
  elsewhere?: Word;
}

/**
 * One purchase, as plain JSON: what was asked and offered, everything that was signed, and what the seller said. It
 * can be kept anywhere and given back to `accept` or `continue`. **It is as good as the goods:** it holds the
 * request's own headers, and whoever has the record of a card's payment can collect what was bought.
 */
export interface PurchaseRecord {
  version: 2;
  /** One more at each change. Of two records in which as much was signed, the higher is the later. */
  change: number;
  protocol: string;
  h: string;
  /** What was asked for, before any redirect. */
  asked: { method: string; url: string; body: string | null };
  /** The request as it reached the address that answered. */
  request: StoredRequest;
  agreement: { url: string; bytes: string };
  /** The seller's offer in its protocol's own form. */
  offer: unknown;
  /** The first of the prices that `ask` showed last, which `accept` takes when it names none. */
  price: string;
  /** What the seller asks for now, as it was shown last. */
  prices: Price[];
  /** Everything signed for this agreement, in order. Nothing is taken out. */
  sent: Sent[];
  /** The seller's last word on the sale, and its reason. */
  said?: { word: Word; reason?: string };
  /**
   * What the seller asks for under an agreement that stands: MPP's challenges as one header holds them, and their
   * end.
   */
  asks?: { challenges: string; until?: string };
}

/** An earlier purchase of the same thing. Before its `until` a new agreement can pay twice. */
export interface Unfinished extends Usable {
  h: string;
  outcome: Accepted["outcome"];
  money: Money;
}

interface Told {
  money: Money;
  /** What can be done now, in the package's own words. */
  next: string;
  /**
   * Why: in the seller's words where it gave any, and else in the package's, which can quote it. What your `choose`
   * threw stands there too. Read it as the seller's text.
   */
  reason?: string;
}

interface FromAsk extends Told {
  /**
   * Earlier purchases of the same thing (method, address and body) that are not over, or of which something signed
   * can still be taken.
   */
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
export interface HashMismatch extends FromAsk {
  outcome: "hash-mismatch";
  h: string;
  /** The hash of what the seller's link gave. */
  found: string;
  reason: string;
}
export interface AgreementUnavailable extends FromAsk {
  outcome: "agreement-unavailable";
  reason: string;
}
export interface CannotPay extends FromAsk {
  outcome: "cannot-pay";
  reason: string;
}

interface OfAgreement extends Told {
  h: string;
  agreement: Agreement;
}
interface Offered extends OfAgreement {
  outcome: "agreement-offered";
  offer: "open";
  /** The ways to pay that this buyer can take. `accept` takes the first when it names none. */
  prices: Price[];
}
export interface AgreementOffered extends Offered, FromAsk {
  /** The first of `prices`. */
  price: Price;
  /** The address that made this offer, which after a redirect is not the one asked. What is accepted goes there. */
  answeredBy: string;
  /** This purchase as plain JSON, for an agent that accepts it from another process. */
  record: PurchaseRecord;
}
/** What `ask` gives. */
export type Asked =
  NoPaymentNeeded | NoAgreement | AskDeclined | AgreementOffered | HashMismatch | AgreementUnavailable | CannotPay;

/** `until` is that of something signed and not taken. */
interface FromAccept extends OfAgreement, Usable {
  /** Where the agreement stands, once it was made before the payment. */
  agreedIn?: Landed;
  /**
   * What the agreement itself moved, on a ledger that cannot move nothing. It is no part of the price, and `money`
   * says nothing of it.
   */
  agreedFor?: Pick<Price, "amount" | "currency" | "text">;
  /** Why `save` did not keep the seller's answer. The purchase goes on without. */
  unsaved?: string;
}
export interface NotSigned extends FromAccept, Offered {}
export interface Agreed extends FromAccept {
  outcome: "agreed";
  offer: "open";
  /** What the seller asks for now. Empty when it asks for nothing that can be read here. */
  prices: Price[];
}
export interface Bought extends FromAccept {
  outcome: "bought";
  /**
   * `here`: they are `response`. `gone`: the seller has none to give, or no more. `not-ready`: not released yet.
   * `not-given`: not with this answer. `reason` says why, where the seller does.
   */
  goods: "here" | "gone" | "not-ready" | "not-given";
  /**
   * The seller's answer as it came, when there was one and its body is still to be read. A redirect is not followed.
   */
  response?: Response;
  /** Where a payment on a public ledger stands. */
  paidIn?: Landed;
  /** The seller's name for a payment that no public ledger shows. */
  reference?: string;
}
export interface PaymentNotAccepted extends FromAccept {
  outcome: "payment-not-accepted";
  /** `open`: the same agreement can be accepted again. `ended`: ask again for a new one. */
  offer: "open" | "ended";
  prices: Price[];
}
export interface PaymentDeclined extends FromAccept {
  outcome: "seller-declined";
  offer: "open";
  prices: Price[];
  response?: Response;
}
export interface StillWorking extends FromAccept {
  outcome: "still-working";
}
export interface Stopped extends FromAccept {
  outcome: "stopped";
}
/** What `accept` and `continue` give. */
export type Accepted = NotSigned | Agreed | Bought | PaymentNotAccepted | PaymentDeclined | StillWorking | Stopped;
