// The buyer's flow: ask, accept, continue. It knows no protocol and no rail, and what each answer says comes from the one
// table in shared/outcomes.json, which the seller's side is built from too.
import { decodeBase64, encodeBase64, readHashHex, writeHashHex } from "@integraledger/lcp-core";
import { findDefaultAsset } from "@x402/evm";
import { formatUnits } from "viem";
import { LARGEST_AGREEMENT, agreementOf, fetchAgreement } from "./agreement.js";
import type { Answer, AnswerRow } from "./answers.js";
import { payByCard, samePrices, type Card } from "./card.js";
import { jsonInBody, reasonIn, sendFollowing, storeRequest, type Fetch } from "./http.js";
import { prefer, protocolNamed, readOffered } from "./offers.js";
import { sameOption } from "./protocol.js";
import { WAIT, sendUntilKnown, type Wait } from "./sending.js";
import { TABLE } from "./shared.js";
import type {
  Accepted,
  Addition,
  Asked,
  Option,
  Preference,
  Price,
  PurchaseRecord,
  Row,
  Signed,
  Signer,
  Unfinished,
} from "./types.js";

export interface BuyerOptions extends Preference {
  /** The buyer's own signer. */
  signer: Signer;
  /** Pays what a seller asks for once an agreement stands. Without it, such a purchase stops at `agreed`. */
  card?: Card;
  wait?: Partial<Wait>;
  /** Given a purchase's record each time something was signed for it, before it is sent. If it throws, nothing is sent. */
  save?: (record: PurchaseRecord) => void | Promise<void>;
  /** The largest agreement read, in bytes. 1 MB when absent. */
  largestAgreement?: number;
  /** Whether an agreement is fetched from a link that is not `https`. LCP requires `https`. */
  allowHttp?: boolean;
  /** How many seconds a signature can be used, given what the seller's offer lets. That, when absent. */
  usableSeconds?: (offered: number) => number;
  /** The present time in milliseconds. The machine's clock when absent. */
  clock?: () => number;
  fetch?: Fetch;
  /** Other words for `next`, by the row or the addition of the shared table they replace. */
  words?: Partial<Record<Row | Addition, string>>;
}

export interface AcceptOptions extends Preference {
  /** Another signer than the buyer's. */
  signer?: Signer;
  /** Another way to pay by card than the buyer's. */
  card?: Card;
  wait?: Partial<Wait>;
  /** Ends the wait. The purchase goes on at the seller, and can be continued. */
  signal?: AbortSignal;
}
export type ContinueOptions = Pick<AcceptOptions, "signer" | "wait" | "signal">;

export interface Buyer {
  /** Asks for something, as `fetch` does, and gives back the agreement and the price if there are any. Signs nothing. */
  ask(input: string | URL | Request, init?: RequestInit): Promise<Asked>;
  /**
   * Accepts one agreement, named by its H or given as its record: signs the payment, sends it, and follows the purchase
   * to an outcome. Where the seller asks for its payment only once the agreement stands, the first call makes the
   * agreement and gives the prices, and the next one pays by card. While a payment is in hand it continues it, and signs
   * nothing.
   */
  accept(purchase: string | PurchaseRecord, options?: AcceptOptions): Promise<Accepted>;
  /** Sends what was signed last again, and follows the purchase to an outcome. It never signs another payment. */
  continue(purchase: string | PurchaseRecord, options?: ContinueOptions): Promise<Accepted>;
  /** The record of a purchase or an offer, as plain JSON. */
  record(h: string): PurchaseRecord | undefined;
  /** Drops an offer or a purchase from memory. */
  forget(h: string): void;
}

interface Purchase {
  record: PurchaseRecord;
  /** What the seller last said of the sale, when it has said anything in this process. */
  last?: AnswerRow;
  running?: Promise<Accepted>;
}

/** The rows in which the sale is open, and what was signed last was plainly not taken. */
const OPEN: (AnswerRow | undefined)[] = ["agreed", "not-taken", "seller-refused"];

function priceOf({ amount, asset, network }: Option): Price {
  const known = findDefaultAsset(asset, network as `${string}:${string}`);
  if (known === undefined) return { amount, asset, network };
  const currency = known.symbol ?? known.name;
  return { amount, asset, network, currency, text: `${formatUnits(BigInt(amount), known.decimals)} ${currency}` };
}

const begun = ({ signed, agreed }: PurchaseRecord): boolean => signed !== undefined || agreed !== undefined;
const agreementIn = ({ agreement }: PurchaseRecord) => agreementOf(agreement.url, decodeBase64(agreement.bytes));

export function lcpBuyer(buyer: BuyerOptions): Buyer {
  const { fetch = globalThis.fetch, clock = Date.now, usableSeconds = (offered: number) => offered } = buyer;
  const purchases = new Map<string, Purchase>();
  const waiting = (own?: Partial<Wait>): Wait => ({ ...WAIT, ...buyer.wait, ...own });
  const word = (row: Row) => buyer.words?.[row] ?? TABLE.outcomes[row].next;
  const addition = (name: Addition) => buyer.words?.[name] ?? TABLE.additions[name];

  /** Purchases of the same thing whose payment is in hand or has stopped. One that is agreed and no more is neither. */
  function unfinished(asked: PurchaseRecord["asked"]): Unfinished[] {
    return [...purchases.values()].flatMap(({ record, last, running }) => {
      const { method, url, body } = record.asked;
      const signed = record.signed ?? (last === "off-chain" || last === "stopped" ? record.agreed?.signed : undefined);
      if (signed === undefined || method !== asked.method || url !== asked.url || body !== asked.body) return [];
      if (running === undefined && (OPEN.includes(last) || last === "ended" || last === "settled")) return [];
      return [{ h: record.h, outcome: last === "stopped" ? "stopped" : "still-working", until: signed.until }];
    });
  }

  async function ask(input: string | URL | Request, init?: RequestInit): Promise<Asked> {
    const first = await storeRequest(input, init);
    const asked = { method: first.method, url: first.url, body: first.body };
    const { response, request } = await sendFollowing(fetch, first, init?.signal ?? undefined);
    const say = <R extends Row>(row: R) => {
      const {
        outcome,
        money,
      }: { outcome: (typeof TABLE.outcomes)[R]["outcome"]; money: (typeof TABLE.outcomes)[R]["money"] } =
        TABLE.outcomes[row];
      return { outcome, money, next: word(row), unfinished: unfinished(asked) };
    };

    if (response.status !== 402) {
      if (response.ok) return { ...say("no-payment-needed"), response };
      const reason = reasonIn(await jsonInBody(response.clone())) ?? `the seller answered ${response.status}`;
      return { ...say("declined"), reason, response };
    }
    const offered = readOffered(response, buyer);
    if (offered.is === "no-agreement") return { ...say("no-agreement"), response };
    await response.body?.cancel();
    if (offered.is === "broken") return { ...say("agreement-unavailable"), reason: offered.reason };
    if (offered.is === "cannot-pay") return { ...say("cannot-pay"), reason: offered.reason };

    const { protocol, legalContextUrl, offer, option } = offered;
    const h = writeHashHex(offered.h);
    const signals = [AbortSignal.timeout(waiting().total * 1000), ...(init?.signal ? [init.signal] : [])];
    const fetched = await fetchAgreement(legalContextUrl, offered.h, {
      fetch,
      largest: buyer.largestAgreement ?? LARGEST_AGREEMENT,
      allowHttp: buyer.allowHttp ?? false,
      signal: AbortSignal.any(signals),
    });
    if (fetched.is === "unavailable") return { ...say("agreement-unavailable"), reason: fetched.reason };
    if (fetched.is === "mismatch") return { ...say("hash-mismatch"), h, found: fetched.found };

    const { agreement } = fetched;
    const stored = { url: agreement.url, bytes: encodeBase64(agreement.bytes) };
    const record: PurchaseRecord = {
      version: 1,
      protocol: protocol.name,
      h,
      asked,
      request,
      agreement: stored,
      offer,
      option,
    };
    purchases.set(h, { record });
    const told = say("offered");
    return {
      ...told,
      next: option.agreesOnly ? `${told.next} ${addition("agreement-first")}` : told.next,
      offer: "open",
      h,
      agreement,
      price: priceOf(option),
      payTo: option.payTo,
      answeredBy: request.url,
      record: structuredClone(record),
    };
  }

  function find(purchase: string | PurchaseRecord): Purchase {
    if (typeof purchase === "string") {
      const held = purchases.get(purchase.toLowerCase());
      if (held === undefined)
        throw new Error(`there is no purchase with the H ${purchase} here: ask first, or give its record`);
      return held;
    }
    const held = purchases.get(purchase.h);
    if (held !== undefined && begun(held.record)) return held;
    if (purchase.version !== 1)
      throw new Error("this is not a purchase record that this version of the package can read");
    protocolNamed(purchase.protocol);
    const restored: Purchase = { record: structuredClone(purchase) };
    purchases.set(purchase.h, restored);
    return restored;
  }

  /** One run for a purchase at a time: a second call while one is running is given the same outcome. */
  function once(purchase: Purchase, run: () => Promise<Accepted>): Promise<Accepted> {
    purchase.running ??= run().finally(() => delete purchase.running);
    return purchase.running;
  }

  /** Keeps what the seller said, and tells it in the words of the table. */
  function tell(
    purchase: Purchase,
    signed: Signed,
    card: Card | undefined,
    { answer, response }: { answer: Answer; response?: Response },
    warning?: string,
  ): Accepted {
    const { row, reason, transaction, network = signed.network, asks, offer } = answer;
    const landed = transaction === undefined || network === undefined ? undefined : { transaction, network };
    if (offer !== undefined) purchase.record = { ...purchase.record, offer };
    // A purchase that settled stays settled: a later answer about a proof, or a lost connection, does not reopen it.
    if (purchase.last !== "settled") {
      purchase.last = row;
      if (asks !== undefined) {
        const { signed: _, agreed, ...record } = purchase.record;
        const agreedIn = landed ?? agreed?.agreedIn;
        purchase.record = {
          ...record,
          agreed: { signed: agreed?.signed ?? signed, asks, ...(agreedIn ? { agreedIn } : {}) },
        };
      }
    }

    const { h, agreed } = purchase.record;
    const byCard = signed.does === "pays-by-card" ? addition("by-card") : undefined;
    const say = (...words: (string | undefined)[]) => ({
      h,
      money: TABLE.outcomes[row].money,
      until: signed.until,
      next: [...words, warning].filter((one) => one !== undefined).join(" "),
      agreement: agreementIn(purchase.record),
      ...(agreed?.agreedIn ? { agreedIn: agreed.agreedIn } : {}),
      ...(reason === undefined ? {} : { reason }),
    });
    switch (row) {
      case "agreed": {
        const prices = asks?.prices ?? [];
        const words = prices.length === 0 ? addition("no-price") : card === undefined ? addition("no-card") : word(row);
        return { outcome: "agreed", offer: "open", ...say(words), prices };
      }
      case "settled": {
        const goods = answer.goods ?? "here";
        const words =
          goods === "gone" ? addition("goods-gone") : goods === "not-ready" ? addition("goods-not-ready") : word(row);
        const paid =
          byCard === undefined ? (landed ? { paidIn: landed } : {}) : transaction ? { reference: transaction } : {};
        return { outcome: "bought", ...say(words), goods, response: response!, ...paid };
      }
      case "not-taken":
        return { outcome: "payment-not-accepted", offer: "open", ...say(word(row), byCard) };
      case "ended":
        return { outcome: "payment-not-accepted", offer: "ended", ...say(word(row)) };
      case "seller-refused":
        return { outcome: "seller-declined", offer: "open", ...say(word(row), byCard), response: response! };
      case "stopped":
        return { outcome: "stopped", ...say(word(row)) };
      case "still-working":
      case "off-chain":
      case "proof-needed":
        return { outcome: "still-working", ...say(word(row)) };
    }
  }

  async function follow(
    purchase: Purchase,
    signed: Signed,
    own: AcceptOptions,
    first: boolean,
    warning?: string,
  ): Promise<Accepted> {
    const { protocol, request, h } = purchase.record;
    const known = await sendUntilKnown({
      fetch,
      clock,
      wait: waiting(own.wait),
      signal: own.signal,
      signer: own.signer ?? buyer.signer,
      protocol: protocolNamed(signed.does === "pays-by-card" ? "mpp" : protocol),
      request,
      h,
      signed,
      first,
      last: purchase.last,
    });
    return tell(purchase, signed, own.card ?? buyer.card, known, warning);
  }

  /** Keeps what was just signed, gives it to `save`, and only then sends it. */
  async function sendFirst(
    purchase: Purchase,
    signed: Signed,
    own: AcceptOptions,
    change: Partial<PurchaseRecord> = {},
    warning?: string,
  ) {
    const record: PurchaseRecord = { ...purchase.record, ...change, signed };
    await buyer.save?.(structuredClone(record));
    purchase.record = record;
    delete purchase.last;
    return follow(purchase, signed, own, true, warning);
  }

  /** Pays on a public ledger, or makes the agreement alone where that is what the seller offers. */
  async function sign(purchase: Purchase, own: AcceptOptions): Promise<Accepted> {
    const { offer, option: shown, h, signed: before } = purchase.record;
    const protocol = protocolNamed(purchase.record.protocol);
    const { usable } = protocol.options(offer);
    // The way to pay that was shown, amount and all, against the seller's latest offer, unless this call names another.
    const another = own.networks ?? own.tokens ?? own.choose;
    const option = another === undefined ? usable.find((one) => sameOption(one, shown)) : prefer(usable, own);
    if (option === undefined)
      throw new Error("the seller's offer has no way to pay that this call allows, so nothing was signed");
    const until = new Date((Math.floor(clock() / 1000) + usableSeconds(protocol.usableSeconds(offer, option))) * 1000);
    const signed = await protocol.sign(own.signer ?? buyer.signer, offer, option, readHashHex(h), until);
    const usableStill = before !== undefined && Date.parse(before.until) > clock();
    const samePayer = (["signer", "network", "asset"] as const).every(
      (one) => before?.[one]?.toLowerCase() === signed[one]?.toLowerCase(),
    );
    return sendFirst(
      purchase,
      signed,
      own,
      { option },
      usableStill && !samePayer ? addition("payer-changed") : undefined,
    );
  }

  /**
   * Pays by card what the seller asks for under the agreement, and never a price that this purchase has not shown. Where
   * the seller's request is over, or was answered already, the agreement is presented again, which asks once more.
   */
  async function pay(purchase: Purchase, own: AcceptOptions): Promise<Accepted> {
    const card = own.card ?? buyer.card;
    const shown = purchase.record.agreed!;
    const over = shown.asks.until !== undefined && Date.parse(shown.asks.until) <= clock();
    if (card === undefined || shown.asks.prices.length === 0 || purchase.last !== "agreed" || over) {
      const now = await follow(purchase, shown.signed, own, false);
      const { asks } = purchase.record.agreed!;
      if (card === undefined || now.outcome !== "agreed" || now.prices.length === 0 || !samePrices(asks, shown.asks))
        return now;
    }
    const { record } = purchase;
    const { signed: agreed, asks } = record.agreed!;
    const signed = await payByCard(card, own.signer ?? buyer.signer, record.h, agreementIn(record), asks, agreed.until);
    return sendFirst(purchase, signed, own);
  }

  async function accept(which: string | PurchaseRecord, options: AcceptOptions = {}): Promise<Accepted> {
    const purchase = find(which);
    return once(purchase, () => {
      const { signed, agreed } = purchase.record;
      if (signed !== undefined && !OPEN.includes(purchase.last)) return follow(purchase, signed, options, false);
      return agreed === undefined ? sign(purchase, options) : pay(purchase, options);
    });
  }

  async function continueIt(which: string | PurchaseRecord, options: ContinueOptions = {}): Promise<Accepted> {
    const purchase = find(which);
    const { h, signed, agreed } = purchase.record;
    const sendable = signed ?? agreed?.signed;
    if (sendable === undefined) throw new Error(`nothing has been signed for the H ${h}: accept it first`);
    return once(purchase, () => follow(purchase, sendable, options, false));
  }

  return {
    ask,
    accept,
    continue: continueIt,
    record: (h) => structuredClone(purchases.get(h.toLowerCase())?.record),
    forget: (h) => void purchases.delete(h.toLowerCase()),
  };
}
