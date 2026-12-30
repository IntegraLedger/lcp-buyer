// The buyer's three calls: ask, accept, continue. They know no ledger, and no protocol by its name. What each answer
// says of the purchase and of the money comes from standing.ts alone.
import { encodeBase64, readHashHex, writeHashHex } from "@integraledger/lcp-core";
import { LARGEST_AGREEMENT, fetchAgreement } from "./agreement.js";
import type { Answer } from "./answers.js";
import { payByCard, type Card } from "./card.js";
import { End, WAIT, type Wait } from "./end.js";
import { failed } from "./errors.js";
import { evm } from "./evm.js";
import { jsonInBody, reasonIn, sendFollowing, storeRequest, unsold, type Fetch } from "./http.js";
import type { Ledgers } from "./ledger.js";
import { payable, protocolNamed, protocolOf, readOffered, wanted } from "./offers.js";
import { accountFor, isOnce, payersOf, placeOfOnce, whyNotBy, type Payers } from "./payers.js";
import { Purchases, heldBack, type Purchase } from "./purchases.js";
import { isUnderAgreement, sentAt } from "./record.js";
import { sendUntilKnown, type Known } from "./sending.js";
import { sayUntil, sentenceOf, standing, toSendAgain } from "./standing.js";
import { agreementIn, told } from "./told.js";
import type { Accepted, Asked, Preference, Price, PurchaseRecord, Sentence, Signed, Signer } from "./types.js";
import { must } from "./values.js";

export interface BuyerOptions extends Preference {
  /** Signs on Ethereum-type networks. Without it their prices are `cannot-pay`, with the reason. */
  signer?: Signer;
  /**
   * The other ledgers that this buyer pays on, by network: its account on each, what only the ledger or the developer
   * knows, and the developer's own signing functions. None when absent.
   */
  ledgers?: Ledgers;
  /** Makes the payment a seller asks for once an agreement stands. Without it, such a purchase stops at `agreed`. */
  card?: Card;
  wait?: Partial<Wait>;
  /**
   * Given a purchase's record each time something was signed for it, before that is sent, and again after each
   * answer. When it fails before something is sent, nothing is sent. One of your own should fail when what it keeps
   * of the purchase holds something that the new record does not know: `knows(record, kept)`.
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
  /** Another signer than the buyer's own `signer`, for EVM networks. */
  signer?: Signer;
  wait?: Partial<Wait>;
  /** Ends the wait. What was sent goes on at the seller, and can be continued. */
  signal?: AbortSignal;
}
export interface AcceptOptions extends ContinueOptions {
  /**
   * The `id` of the price to pay. On a ledger, the first that `ask` showed last when absent. By card it must be
   * given.
   */
  pays?: string | undefined;
  /** Another way to pay by card than the buyer's. */
  card?: Card;
}

export interface Buyer {
  /**
   * Asks for something, as `fetch` does, and gives back the agreement and the prices if there are any. Signs nothing.
   * When the seller offers the agreement of a purchase that has begun, `money` and `next` say how that purchase
   * stands.
   */
  ask(input: string | URL | Request, init?: RequestInit): Promise<Asked>;
  /**
   * Accepts one agreement, named by its H or given as its record: signs, sends, and follows the purchase to an
   * outcome. Where the seller asks for its payment only once the agreement stands, this makes the agreement and gives
   * the prices, and accepting again with `pays` pays one of them. While something is in hand it continues that, and
   * signs no payment.
   *
   * It throws only before a payment is sent.
   */
  accept(purchase: string | PurchaseRecord, options?: AcceptOptions): Promise<Accepted>;
  /**
   * Follows a purchase that has begun: sends again what is in hand, or collects again what was bought. It signs no
   * payment. On a sale that is open again it is a fresh attempt with the same payment on a ledger. By card it asks
   * how the sale stands, and pays nothing.
   */
  continue(purchase: string | PurchaseRecord, options?: ContinueOptions): Promise<Accepted>;
  /** The record of a purchase or an offer, as plain JSON. */
  record(h: string): PurchaseRecord | undefined;
  /**
   * Drops an offer or a purchase from memory. After it, do not use what was shown for that H before. It throws while
   * a payment of that purchase is being made or can still be taken: forgotten, it would be paid again.
   */
  forget(h: string): void;
}

const notSigned = (why: string): Known => ({ reason: `nothing was signed: ${why}` });
const noPrice = ({ pays }: AcceptOptions): Known =>
  notSigned(
    pays === undefined
      ? "the price that was shown is asked for no more, and no other was named"
      : `there is no price with the id ${pays}`,
  );

/** What was signed for the agreement itself, whose signer signs what is paid under it. */
const agreementOn = ({ sent }: PurchaseRecord) => sent.findLast(({ does }) => does !== "pays-by-card");

export function lcpBuyer(settings: BuyerOptions): Buyer {
  const { fetch = globalThis.fetch, clock = Date.now, usableSeconds = (shown: number) => shown, words } = settings;
  const payers = payersOf(settings);
  const purchases = new Purchases(clock, settings.save);
  const waiting = (own?: Partial<Wait>): Wait => ({ ...WAIT, ...settings.wait, ...own });
  const say = (sentence: Sentence) => sentenceOf(sentence, words);

  /** What to know before anything more is paid for a thing: what is to be continued, and what is to be waited for. */
  const warned = (earlier: ReturnType<Purchases["begun"]>): string[] => {
    const last = earlier
      .flatMap(({ isOver, one }) => (isOver && one.until !== undefined ? [one] : []))
      .sort((one, other) => Date.parse(one.until ?? "") - Date.parse(other.until ?? ""))
      .at(-1);
    return [
      ...(earlier.some(({ isOver }) => !isOver) ? [say("unfinished")] : []),
      ...(last === undefined ? [] : [say("still-lands").replace("{until}", sayUntil(last))]),
    ];
  };

  async function ask(input: string | URL | Request, init?: RequestInit): Promise<Asked> {
    const end = new End(waiting().total, init?.signal ?? (input instanceof Request ? input.signal : undefined));
    const first = await end.within(() => storeRequest(input, init));
    const asked = { method: first.method, url: first.url, body: first.body };
    const { response, request } = await end.within((signal) => sendFollowing(fetch, first, signal));
    const earlier = purchases.begun(asked);
    const nothing = { money: "not-moved" as const, unfinished: earlier.map(({ one }) => one) };
    const saying = <O extends Asked["outcome"]>(outcome: O) => ({ outcome, ...nothing, next: say(outcome) });

    if (response.status !== 402) {
      if (response.ok) return { ...saying("no-payment-needed"), response };
      const read = end.within((signal) => jsonInBody(response.clone(), signal)).then(reasonIn, () => undefined);
      const reason = (await read) ?? unsold(response);
      return { ...saying("seller-declined"), reason, response };
    }
    const offered = readOffered(response, payers, settings, clock());
    if (offered.is === "no-agreement") {
      const next = [...warned(earlier), say("no-agreement")].join(" ");
      return { ...saying("no-agreement"), next, response };
    }
    void response.body?.cancel();
    if (offered.is === "broken") return { ...saying("agreement-unavailable"), reason: offered.reason };
    if (offered.is === "cannot-pay") return { ...saying("cannot-pay"), reason: offered.reason };

    const h = writeHashHex(offered.h);
    const fetched = await end.within((signal) =>
      fetchAgreement(offered.legalContextUrl, offered.h, {
        fetch,
        largest: settings.largestAgreement ?? LARGEST_AGREEMENT,
        allowHttp: settings.allowHttp ?? false,
        signal,
      }),
    );
    if (fetched.is === "unavailable") return { ...saying("agreement-unavailable"), reason: fetched.reason };
    if (fetched.is === "mismatch") {
      const { found, reason } = fetched;
      return { ...saying("hash-mismatch"), h, found, reason };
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
    const held = purchases.offered(record);
    if ("heldFor" in held) {
      const { method, url } = held.heldFor;
      const other = "where the method, the address or the body was another; `forget` drops that one";
      const reason = `the seller's agreement is the one that it gave for ${method} ${url}, ${other}`;
      return { ...saying("agreement-unavailable"), reason };
    }
    const { purchase, anew } = held;
    // Kept too, so that a restart goes by what was shown last. A store that fails is asked again before anything is
    // sent.
    if (anew) await end.within(() => purchases.keep(purchase, anew)).catch(() => {});
    const { money, next } = standing(purchase.record, { now: clock(), words });
    // Copies, here and wherever prices are given out: what a developer notes on one is no part of the record.
    const shown = structuredClone(purchase.record.prices);
    const beware = [
      ...warned(earlier.filter(({ one }) => one.h !== h)),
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

  const tell = ({ record }: Purchase, own: AcceptOptions, known: Known = {}): Accepted =>
    told(record, known, { now: clock(), card: (own.card ?? settings.card) !== undefined, words });

  /** The accounts of one call, which can have a signer of its own. */
  const payersFor = ({ signer }: AcceptOptions): Payers => (signer ? { ...payers, evm: evm(signer) } : payers);

  async function follow(purchase: Purchase, at: number, own: AcceptOptions, end: End, first = false): Promise<Known> {
    const act = agreementOn(purchase.record);
    const sending = {
      fetch: (...request: Parameters<Fetch>) => {
        if (purchase.pending?.act) delete purchase.pending;
        return fetch(...request);
      },
      clock,
      wait: waiting(own.wait),
      end,
      prover: act && accountFor(act.price, payersFor(own))?.prover,
      protocol: protocolOf(purchase.record, sentAt(purchase.record, at)),
      // Under an agreement only what is asked for there is a price, and not the offer that led to it.
      pricesIn: (record: PurchaseRecord, answer: Answer) =>
        answer.offer === undefined || isUnderAgreement(record)
          ? answer.prices
          : wanted(payable(protocolNamed(record.protocol).prices(answer.offer, payers)), settings),
      keep: (record: PurchaseRecord) => purchases.keep(purchase, record),
    };
    return sendUntilKnown(sending, purchase.record, at, first);
  }

  /**
   * Signs, keeps the record of it, and only then sends. `prepare` learns what is to be signed, and what it gives asks
   * the signer. Where one H is signed once and the signer was asked before, that is waited for.
   */
  async function signAndSend(
    purchase: Purchase,
    own: AcceptOptions,
    end: End,
    price: Price,
    prepare: (signal: AbortSignal) => Promise<() => Promise<Signed>>,
    isOnly = false,
  ): Promise<Known> {
    if (!purchase.pending?.isOnce) purchases.sign(purchase, price, isOnly, await end.within(prepare));
    const signed = purchase.pending?.signed;
    await end.within(() => signed);
    await end.within(() => purchases.keep(purchase, purchase.record));
    return follow(purchase, purchase.record.sent.length - 1, own, end, true);
  }

  /** Pays on a public ledger, or makes the agreement alone where that is what the seller asks for first. */
  async function payOnLedger(purchase: Purchase, own: AcceptOptions, end: End): Promise<Accepted> {
    const { record } = purchase;
    const price = record.prices.find(({ id }) => id === (own.pays ?? record.price));
    if (price === undefined) return tell(purchase, own, noPrice(own));
    // Where one H is signed once, what was signed is all that is ever sent for it.
    const once = placeOfOnce(record);
    if (once >= 0 && sentAt(record, once).price.id === price.id)
      return tell(purchase, own, await follow(purchase, once, own, end));
    const isOnly = isOnce({ does: "pays", price });
    if (once >= 0 || (isOnly && record.sent.length > 0)) {
      return tell(
        purchase,
        own,
        notSigned("another price of this agreement was signed already, and here an agreement is signed once"),
      );
    }
    const by = payersFor(own);
    const why = whyNotBy(price, by);
    if (why !== undefined) throw failed("no-setting", why);
    // The price as the seller's latest offer has it, and never for longer than was shown.
    const shown = must(price.seconds, "end to the price");
    const seconds = Math.min(usableSeconds(shown), shown);
    const prepare = (signal: AbortSignal) => {
      const life = { now: clock(), seconds, signal };
      return protocolNamed(record.protocol).prepare(by, record.offer, price, readHashHex(record.h), life);
    };
    return tell(purchase, own, await signAndSend(purchase, own, end, price, prepare, isOnly));
  }

  /**
   * Under an agreement that stands: pays the price that is named, by card. When none is, or it is no longer asked
   * for, shows the prices.
   */
  async function payUnderAgreement(purchase: Purchase, own: AcceptOptions, end: End): Promise<Accepted> {
    const card = own.card ?? settings.card;
    const { asks, said, sent } = purchase.record;
    const over = said?.word !== "agreed" || (asks?.until !== undefined && Date.parse(asks.until) <= clock());
    if (own.pays === undefined || over) {
      const agreement = sent.findLastIndex(({ does }) => does === "agrees");
      const known = await follow(purchase, agreement, own, end);
      // What the seller has just asked for is good, whatever this machine's clock says of its end.
      const isOpen = known.answer?.word === "agreed" && standing(purchase.record, { now: clock() }).offer === "open";
      if (own.pays === undefined || !isOpen) return tell(purchase, own, known);
    }
    const { record } = purchase;
    const price = record.prices.find(({ id }) => id === own.pays);
    if (price === undefined) return tell(purchase, own, noPrice(own));
    if (card === undefined) return tell(purchase, own);
    const act = agreementOn(record);
    const { address, prover } = (act && accountFor(act.price, payersFor(own))) ?? {};
    if (address === undefined || prover === undefined)
      throw failed("no-setting", "this buyer has no key or setting for the ledger that the agreement stands on");
    const sign = () => payByCard(card, { address, prover }, record, price, agreementIn(record));
    return tell(purchase, own, await signAndSend(purchase, own, end, price, () => Promise.resolve(sign)));
  }

  async function accept(which: string | PurchaseRecord, options: AcceptOptions = {}): Promise<Accepted> {
    const purchase = purchases.find(which);
    return purchases.oneAtATime(purchase, async () => {
      const end = new End(waiting(options.wait).total, options.signal);
      const { record } = purchase;
      const { offer } = standing(record, { now: clock() });
      const held = heldBack(purchase, options.pays);
      if (held !== undefined) return tell(purchase, options, { reason: held });
      if (offer === "ended") return tell(purchase, options);
      if (offer !== "open") return tell(purchase, options, await follow(purchase, toSendAgain(record), options, end));
      return (isUnderAgreement(record) ? payUnderAgreement : payOnLedger)(purchase, options, end);
    });
  }

  async function continueIt(which: string | PurchaseRecord, options: ContinueOptions = {}): Promise<Accepted> {
    const purchase = purchases.find(which);
    const at = toSendAgain(purchase.record);
    if (at < 0) throw failed("no-purchase", `nothing has been signed for the H ${purchase.record.h}: accept it first`);
    return purchases.oneAtATime(purchase, async () => {
      const end = new End(waiting(options.wait).total, options.signal);
      return tell(purchase, options, await follow(purchase, at, options, end));
    });
  }

  for (const record of settings.records ?? []) purchases.find(record);

  return {
    ask,
    accept,
    continue: continueIt,
    record: (h) => purchases.record(h),
    forget: (h) => {
      purchases.forget(h);
    },
  };
}
