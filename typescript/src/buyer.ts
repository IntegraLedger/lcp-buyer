// The buyer's three calls: ask, accept, continue. They know no ledger, and no protocol by its name. What each answer says of the
// purchase and of the money comes from standing.ts alone.
import { decodeBase64, encodeBase64, readHashHex, writeHashHex } from "@integraledger/lcp-core";
import { LARGEST_AGREEMENT, agreementOf, fetchAgreement } from "./agreement.js";
import type { Answer } from "./answers.js";
import { payByCard, type Card } from "./card.js";
import { End, WAIT, type Wait } from "./end.js";
import { given, jsonInBody, must, reasonIn, sendFollowing, storeRequest, type Fetch } from "./http.js";
import { protocolNamed, protocolOf, readOffered, wanted } from "./offers.js";
import { offeredAgain, recordIn, sentAt, signedNow, together } from "./record.js";
import { sendUntilKnown, type Known } from "./sending.js";
import { TABLE } from "./shared.js";
import { standing, toSendAgain } from "./standing.js";
import type {
  Accepted,
  Asked,
  Landed,
  Preference,
  PurchaseRecord,
  Sent,
  Sentence,
  Signed,
  Signer,
  Unfinished,
} from "./types.js";

export interface BuyerOptions extends Preference {
  /** The buyer's own signer. */
  signer: Signer;
  /** Makes the payment a seller asks for once an agreement stands. Without it, such a purchase stops at `agreed`. */
  card?: Card;
  wait?: Partial<Wait>;
  /**
   * Given a purchase's record each time something was signed for it, before that is sent, and again after each answer. When it
   * fails before something is sent, nothing is sent. One of your own should fail when what it keeps of the purchase holds
   * something that the new record does not know: `knows(record, kept)`.
   */
  save?: (record: PurchaseRecord) => void | Promise<void>;
  /** Records that were saved before, so that this buyer knows of those purchases. Nothing is sent for them. */
  records?: PurchaseRecord[];
  /** The largest agreement read, in bytes. 1 MB when absent. */
  largestAgreement?: number;
  /** Whether an agreement is fetched from a link that is not `https`. LCP requires `https`. */
  allowHttp?: boolean;
  /** How many seconds a signature can be used, given what was shown as the price's `seconds`. That, when absent. */
  usableSeconds?: (shown: number) => number;
  /** The present time in milliseconds. The machine's clock when absent. */
  clock?: () => number;
  fetch?: Fetch;
  /** Other sentences for `next`, by the ones of the shared table they replace. */
  words?: Partial<Record<Sentence, string>>;
}

export interface ContinueOptions {
  /** Another signer than the buyer's. */
  signer?: Signer;
  wait?: Partial<Wait>;
  /** Ends the wait. What was sent goes on at the seller, and can be continued. */
  signal?: AbortSignal;
}
export interface AcceptOptions extends ContinueOptions {
  /** The `id` of the price to pay. On a ledger, the first that `ask` showed last when absent. By card it must be given. */
  pays?: string | undefined;
  /** Another way to pay by card than the buyer's. */
  card?: Card;
}

export interface Buyer {
  /**
   * Asks for something, as `fetch` does, and gives back the agreement and the prices if there are any. Signs nothing. When the
   * seller offers the agreement of a purchase that has begun, `money` and `next` say how that purchase stands.
   */
  ask(input: string | URL | Request, init?: RequestInit): Promise<Asked>;
  /**
   * Accepts one agreement, named by its H or given as its record: signs, sends, and follows the purchase to an outcome. Where
   * the seller asks for its payment only once the agreement stands, this makes the agreement and gives the prices, and
   * accepting again with `pays` pays one of them. While something is in hand it continues that, and signs no payment.
   *
   * It throws only before a payment is sent.
   */
  accept(purchase: string | PurchaseRecord, options?: AcceptOptions): Promise<Accepted>;
  /**
   * Follows a purchase that has begun: sends again what is in hand, or collects again what was bought. It signs no payment.
   * On a sale that is open again it is a fresh attempt with the same payment on a ledger. By card it asks how the sale
   * stands, and pays nothing.
   */
  continue(purchase: string | PurchaseRecord, options?: ContinueOptions): Promise<Accepted>;
  /** The record of a purchase or an offer, as plain JSON. */
  record(h: string): PurchaseRecord | undefined;
  /** Drops an offer or a purchase from memory. */
  forget(h: string): void;
}

interface Purchase {
  record: PurchaseRecord;
  running?: { callers: number; told: Promise<Accepted>; copies: Response[] };
}

const agreementIn = ({ agreement }: PurchaseRecord) => agreementOf(agreement.url, decodeBase64(agreement.bytes));

type Asking = PurchaseRecord["asked"];
const isSameThing = (one: Asking, other: Asking): boolean =>
  one.method === other.method && one.url === other.url && one.body === other.body;

const noPrice = ({ pays }: AcceptOptions): Known => ({
  silence:
    pays === undefined
      ? "nothing was signed: the price that was shown is asked for no more, and no other was named"
      : `nothing was signed: there is no price with the id ${pays}`,
});

/** Where something that was sent stands on a public ledger, as the seller names it. */
const landed = ({ reference, network, price }: Sent): Landed | undefined => {
  const on = network ?? price.network;
  return reference === undefined || on === undefined ? undefined : { transaction: reference, network: on };
};

export function lcpBuyer(buyer: BuyerOptions): Buyer {
  const { fetch = globalThis.fetch, clock = Date.now, usableSeconds = (shown: number) => shown, words } = buyer;
  const purchases = new Map<string, Purchase>();
  const waiting = (own?: Partial<Wait>): Wait => ({ ...WAIT, ...buyer.wait, ...own });
  const say = (sentence: Sentence) => words?.[sentence] ?? TABLE.sentences[sentence];

  /** Purchases of the same thing that have begun and are not over: in hand, stopped, or agreed and not paid. */
  function unfinished(thing: PurchaseRecord["asked"]): Unfinished[] {
    return [...purchases.values()].flatMap(({ record }) => {
      const { asked, sent, h, asks } = record;
      if (sent.length === 0 || !isSameThing(asked, thing)) return [];
      const { outcome, offer, money } = standing(record, { now: clock() });
      const over = outcome === "bought" || offer === "ended" || (offer === "open" && asks === undefined);
      return over ? [] : [{ h, outcome, money }];
    });
  }

  async function ask(input: string | URL | Request, init?: RequestInit): Promise<Asked> {
    const end = new End(waiting().total, init?.signal ?? (input instanceof Request ? input.signal : undefined));
    const first = await end.within(() => storeRequest(input, init));
    const asked = { method: first.method, url: first.url, body: first.body };
    const { response, request } = await end.within((signal) => sendFollowing(fetch, first, signal));
    const nothing = { money: "not-moved" as const, unfinished: unfinished(asked) };

    if (response.status !== 402) {
      if (response.ok) return { outcome: "no-payment-needed", ...nothing, next: say("no-payment-needed"), response };
      const read = end.within((signal) => jsonInBody(response.clone(), signal)).then(reasonIn, () => undefined);
      const reason = (await read) ?? `the seller answered ${response.status}`;
      return { outcome: "seller-declined", ...nothing, next: say("seller-declined"), reason, response };
    }
    const offered = readOffered(response, buyer, clock());
    if (offered.is === "no-agreement")
      return { outcome: "no-agreement", ...nothing, next: say("no-agreement"), response };
    void response.body?.cancel();
    if (offered.is !== "offer") {
      const outcome = offered.is === "broken" ? "agreement-unavailable" : offered.is;
      return { outcome, ...nothing, next: say(outcome), reason: offered.reason };
    }

    const h = writeHashHex(offered.h);
    const fetched = await end.within((signal) =>
      fetchAgreement(offered.legalContextUrl, offered.h, {
        fetch,
        largest: buyer.largestAgreement ?? LARGEST_AGREEMENT,
        allowHttp: buyer.allowHttp ?? false,
        signal,
      }),
    );
    if (fetched.is === "unavailable") {
      return {
        outcome: "agreement-unavailable",
        ...nothing,
        next: say("agreement-unavailable"),
        reason: fetched.reason,
      };
    }
    if (fetched.is === "mismatch") {
      const { found, reason } = fetched;
      return { outcome: "hash-mismatch", ...nothing, next: say("hash-mismatch"), h, found, reason };
    }

    const { agreement } = fetched;
    const { protocol, offer, prices } = offered;
    const record: PurchaseRecord = {
      version: 2,
      change: 0,
      protocol: protocol.name,
      h,
      asked,
      request,
      agreement: { url: agreement.url, bytes: encodeBase64(agreement.bytes) },
      offer,
      price: must(prices[0], "price").id,
      prices,
      sent: [],
    };
    // A purchase that has begun is never replaced: the seller may offer the same agreement twice. While it is open and nothing
    // was agreed, what is offered now to one who asks for the same thing is what `accept` takes. The same agreement offered for
    // another thing changes nothing in it.
    const held = purchases.get(h);
    const purchase = held?.running || held?.record.sent.length ? held : { record };
    purchases.set(h, purchase);
    const isOpen = standing(purchase.record).offer === "open" && purchase.record.asks === undefined;
    if (isOpen && purchase === held && !held.running) {
      const isSame = held.record.protocol === protocol.name && isSameThing(held.record.asked, asked);
      // Kept too, so that a restart goes by what was shown last. A store that fails is asked again before anything is sent.
      await end.within(() => keep(held, offeredAgain(held.record, isSame ? record : held.record))).catch(() => {});
    }
    const { money, next } = standing(purchase.record, { now: clock(), words });
    const shown = purchase.record.prices;
    const beware = [
      ...(nothing.unfinished.some((one) => one.h !== h) ? [say("unfinished")] : []),
      ...(agreement.text === undefined ? [say("not-text")] : []),
    ];
    return {
      outcome: "agreement-offered",
      offer: "open",
      ...nothing,
      money,
      next: [...beware, next].join(" "),
      h,
      agreement,
      price: shown.find(({ id }) => id === purchase.record.price) ?? shown[0] ?? must(prices[0], "price"),
      prices: shown,
      answeredBy: purchase.record.request.url,
      record: structuredClone(purchase.record),
    };
  }

  /** The purchase meant. A record that is given and one in memory are taken together: nothing signed is forgotten. */
  function find(which: string | PurchaseRecord): Purchase {
    if (typeof which === "string") {
      const held = purchases.get(which.toLowerCase());
      if (held === undefined)
        throw new Error(`there is no purchase with the H ${which} here: ask first, or give its record`);
      return held;
    }
    const given = structuredClone(recordIn(which));
    const held = purchases.get(given.h);
    if (held?.running) return held;
    const purchase = { record: held === undefined ? given : together(held.record, given) };
    purchases.set(given.h, purchase);
    return purchase;
  }

  /** One run for a purchase at a time: a second call while one is running is given the same outcome, and the goods too. */
  async function once(purchase: Purchase, run: () => Promise<Accepted>): Promise<Accepted> {
    const running = (purchase.running ??= {
      callers: 0,
      told: run().finally(() => delete purchase.running),
      copies: [],
    });
    const place = running.callers++;
    const told = await running.told;
    if (!("response" in told)) return told;
    // A body is read once: the others' copies are made before the first caller has its own.
    if (place === 0) for (let i = 1; i < running.callers; i++) running.copies.push(told.response.clone());
    return place === 0 ? told : { ...told, response: must(running.copies[place - 1], "copy of the answer") };
  }

  /** What an answer says, or what the record says where there is none. */
  function tell(
    { record }: Purchase,
    own: AcceptOptions,
    { answer, response, silence, unsaved }: Known = {},
  ): Accepted {
    const goods = answer?.goods ?? "not-given";
    const card = (own.card ?? buyer.card) !== undefined;
    const { outcome, offer, money, until, next } = standing(record, { now: clock(), goods, card, words });
    const agreement = record.sent.findLast(({ does, reference }) => does === "agrees" && reference !== undefined);
    const agreedIn = agreement === undefined || record.asks === undefined ? undefined : landed(agreement);
    const reason = answer ? (answer.reason ?? silence) : (silence ?? record.said?.reason);
    const told = {
      h: record.h,
      money,
      next,
      agreement: agreementIn(record),
      ...given({ until, agreedIn, reason, unsaved }),
    };
    const { prices } = record;
    switch (outcome) {
      case "agreement-offered":
      case "agreed":
        return { ...told, outcome, offer: "open", prices };
      case "payment-not-accepted":
        return { ...told, outcome, offer: must(offer, "word on the offer"), prices };
      case "seller-declined":
        return { ...told, outcome, offer: "open", prices, ...given({ response }) };
      case "bought": {
        const paid = must(
          record.sent.find(({ word }) => word === "settled"),
          "payment that settled the sale",
        );
        const paidIn = paid.does === "pays" ? landed(paid) : undefined;
        const reference = paidIn ? undefined : paid.reference;
        return { ...told, outcome, goods, ...given({ paidIn, reference, response }) };
      }
      case "still-working":
      case "stopped":
        return { ...told, outcome };
    }
  }

  async function keep(purchase: Purchase, record: PurchaseRecord): Promise<void> {
    purchase.record = record;
    await buyer.save?.(structuredClone(record));
  }

  async function follow(purchase: Purchase, at: number, own: AcceptOptions, end: End, first = false): Promise<Known> {
    const sending = {
      fetch,
      clock,
      wait: waiting(own.wait),
      end,
      signer: own.signer ?? buyer.signer,
      protocol: protocolOf(purchase.record, sentAt(purchase.record, at)),
      // Under an agreement only what is asked for there is a price, and not the offer that led to it.
      pricesIn: ({ protocol, asks }: PurchaseRecord, answer: Answer) =>
        answer.offer === undefined || asks !== undefined
          ? answer.prices
          : wanted(protocolNamed(protocol).prices(answer.offer).payable, buyer),
      keep: (record: PurchaseRecord) => keep(purchase, record),
    };
    return sendUntilKnown(sending, purchase.record, at, first);
  }

  /** Signs, keeps the record of it, and only then sends. */
  async function signAndSend(
    purchase: Purchase,
    own: AcceptOptions,
    end: End,
    sign: (signer: Signer) => Promise<Signed>,
  ): Promise<Known> {
    const signed = await end.within(() => sign(own.signer ?? buyer.signer));
    const before = purchase.record;
    const record = signedNow(before, signed);
    await end.within(() => buyer.save?.(structuredClone(record)));
    purchase.record = record;
    return follow(purchase, record.sent.length - 1, own, end, true);
  }

  /** Pays on a public ledger, or makes the agreement alone where that is what the seller asks for first. */
  async function payOnLedger(purchase: Purchase, own: AcceptOptions, end: End): Promise<Accepted> {
    const { record } = purchase;
    const price = record.prices.find(({ id }) => id === (own.pays ?? record.price));
    if (price === undefined) return tell(purchase, own, noPrice(own));
    // The price as the seller's latest offer has it, and never for longer than was shown.
    const shown = must(price.seconds, "end to the price");
    const seconds = Math.min(usableSeconds(shown), shown);
    const until = new Date((Math.floor(clock() / 1000) + seconds) * 1000);
    const sign = (signer: Signer) =>
      protocolNamed(record.protocol).sign(signer, record.offer, price, readHashHex(record.h), until);
    return tell(purchase, own, await signAndSend(purchase, own, end, sign));
  }

  /** Under an agreement that stands: pays the price that is named, by card. When none is, or it is no longer asked for, shows the prices. */
  async function payUnderAgreement(purchase: Purchase, own: AcceptOptions, end: End): Promise<Accepted> {
    const card = own.card ?? buyer.card;
    const { asks, said, sent } = purchase.record;
    const over = said?.word !== "agreed" || (asks?.until !== undefined && Date.parse(asks.until) <= clock());
    if (own.pays === undefined || over) {
      const agreement = sent.findLastIndex(({ does }) => does === "agrees");
      const known = await follow(purchase, agreement, own, end);
      // What the seller has just asked for is good, whatever this machine's clock says of its end.
      const isOpen = known.answer?.word === "agreed" && standing(purchase.record).offer === "open";
      if (own.pays === undefined || !isOpen) return tell(purchase, own, known);
    }
    const { record } = purchase;
    const price = record.prices.find(({ id }) => id === own.pays);
    if (price === undefined) return tell(purchase, own, noPrice(own));
    if (card === undefined) return tell(purchase, own);
    const sign = (signer: Signer) => payByCard(card, signer, record, price, agreementIn(record));
    return tell(purchase, own, await signAndSend(purchase, own, end, sign));
  }

  async function accept(which: string | PurchaseRecord, options: AcceptOptions = {}): Promise<Accepted> {
    const purchase = find(which);
    return once(purchase, async () => {
      const end = new End(waiting(options.wait).total, options.signal);
      const { record } = purchase;
      const { offer } = standing(record, { now: clock() });
      if (offer === "ended") return tell(purchase, options);
      if (offer !== "open") return tell(purchase, options, await follow(purchase, toSendAgain(record), options, end));
      return (record.asks === undefined ? payOnLedger : payUnderAgreement)(purchase, options, end);
    });
  }

  async function continueIt(which: string | PurchaseRecord, options: ContinueOptions = {}): Promise<Accepted> {
    const purchase = find(which);
    const at = toSendAgain(purchase.record);
    if (at < 0) throw new Error(`nothing has been signed for the H ${purchase.record.h}: accept it first`);
    return once(purchase, async () => {
      const end = new End(waiting(options.wait).total, options.signal);
      return tell(purchase, options, await follow(purchase, at, options, end));
    });
  }

  for (const record of buyer.records ?? []) find(record);

  return {
    ask,
    accept,
    continue: continueIt,
    record: (h) => structuredClone(purchases.get(h.toLowerCase())?.record),
    forget: (h) => void purchases.delete(h.toLowerCase()),
  };
}
