// The purchases that one buyer holds in memory, by their H. Everything that is signed for one passes through here, and
// nothing signed is forgotten while it can still be taken: what is forgotten is paid again.
import { failed } from "./errors.js";
import { placeOfOnce } from "./payers.js";
import { amountOf } from "./prices.js";
import { recordIn } from "./reading.js";
import { isUnderAgreement, knows, offeredAgain, sentAt, signedNow, together, without } from "./record.js";
import { sayUntil, standing } from "./standing.js";
import type { Accepted, Price, PurchaseRecord, Sent, Signed, Unfinished } from "./types.js";
import { given } from "./values.js";

export interface Purchase {
  record: PurchaseRecord;
  /**
   * The payment that a signer was asked for last, until it is sent. It is with the signer while there is no `act`,
   * and then in the record too. `isOnce`: it is all that is ever signed for this H.
   */
  pending?: { price: Price; isOnce: boolean; signed: Promise<void>; act?: Sent };
  running?: Promise<Accepted>;
}

type Asking = PurchaseRecord["asked"];
const isSameThing = (one: Asking, other: Asking): boolean =>
  one.method === other.method && one.url === other.url && one.body === other.body;

export class Purchases {
  readonly #held = new Map<string, Purchase>();
  readonly #clock: () => number;
  readonly #save: ((record: PurchaseRecord) => void | Promise<void>) | undefined;

  constructor(clock: () => number, save?: (record: PurchaseRecord) => void | Promise<void>) {
    this.#clock = clock;
    this.#save = save;
  }

  record(h: string): PurchaseRecord | undefined {
    return structuredClone(this.#held.get(h.toLowerCase())?.record);
  }

  /** Keeps a record in memory, and gives a copy to `save`. */
  async keep(purchase: Purchase, record: PurchaseRecord): Promise<void> {
    purchase.record = record;
    await this.#save?.(structuredClone(record));
  }

  /** The purchase meant. A record that is given and one in memory are taken together. */
  find(which: string | PurchaseRecord): Purchase {
    if (typeof which === "string") {
      const held = this.#held.get(which.toLowerCase());
      if (held === undefined)
        throw failed("no-purchase", `there is no purchase with the H ${which} here: ask first, or give its record`);
      return held;
    }
    const record = structuredClone(recordIn(which));
    const held = this.#held.get(record.h);
    if (held === undefined) {
      const purchase = { record };
      this.#held.set(record.h, purchase);
      return purchase;
    }
    if (!isSameThing(held.record.asked, record.asked))
      throw failed(
        "disagree",
        `the record is of another thing than the one that the H ${record.h} stands for here, which \`forget\` drops`,
      );
    if (held.running) return held;
    // Where one H is signed once, what was never sent gives way to what another process has signed. So does what is
    // still with the signer: what it gives then is held by nobody.
    const { pending } = held;
    if (pending?.isOnce && placeOfOnce(record) >= 0 && !(pending.act && knows(record, held.record))) {
      if (pending.act) held.record = without(held.record, pending.act);
      delete held.pending;
    }
    held.record = together(held.record, record);
    return held;
  }

  /**
   * The purchase that an offer is of. One that has begun is never replaced, for a seller may offer the same agreement
   * twice. While it is open and nothing was agreed, what is offered now is what `accept` takes: `anew` is its record
   * with that, to be kept. Where the same H stands for another thing here, that thing: such an offer cannot be accepted,
   * for by its H the first would be bought.
   */
  offered(record: PurchaseRecord): { purchase: Purchase; anew?: PurchaseRecord } | { heldFor: Asking } {
    const held = this.#held.get(record.h);
    if (held !== undefined && !isSameThing(held.record.asked, record.asked)) return { heldFor: held.record.asked };
    if (held === undefined || !(held.running || held.pending || held.record.sent.length > 0)) {
      const purchase = { record };
      this.#held.set(record.h, purchase);
      return { purchase };
    }
    const isOpen = standing(held.record, { now: this.#clock() }).offer === "open" && !isUnderAgreement(held.record);
    if (!isOpen || held.running || held.pending) return { purchase: held };
    const isSame = held.record.protocol === record.protocol;
    return { purchase: held, anew: offeredAgain(held.record, isSame ? record : held.record) };
  }

  /**
   * Has something signed, and holds it. What a signer gives after the call is over is held too. Where one H is signed
   * once, the next call waits for that. Elsewhere it asks again, and what was asked for before is dropped when it comes.
   */
  sign(purchase: Purchase, price: Price, isOnce: boolean, sign: () => Promise<Signed>): void {
    const pending: NonNullable<Purchase["pending"]> = { price, isOnce, signed: Promise.resolve() };
    const isLast = () => purchase.pending === pending;
    purchase.pending = pending;
    pending.signed = sign().then(
      (signed) => {
        if (!isLast()) return;
        // Held before it is saved: a store that fails can have written it, and another process sends what the store
        // has.
        purchase.record = signedNow(purchase.record, signed);
        pending.act = sentAt(purchase.record, purchase.record.sent.length - 1);
      },
      (error: unknown) => {
        if (isLast()) delete purchase.pending;
        throw error;
      },
    );
    pending.signed.catch(() => {});
  }

  /**
   * One run for a purchase at a time: a second call while one is running is given the same outcome, and the goods
   * too.
   */
  async oneAtATime(purchase: Purchase, run: () => Promise<Accepted>): Promise<Accepted> {
    const isFirst = purchase.running === undefined;
    const told = await (purchase.running ??= run().finally(() => delete purchase.running));
    // A body is read once. All who wait go on before the first caller has its answer, so their copies are made in time.
    return isFirst || !("response" in told) ? told : { ...told, response: told.response.clone() };
  }

  /**
   * Purchases of the same thing that are in hand, stopped, or agreed and not paid, and those of which something
   * signed can still be taken.
   */
  begun(thing: Asking): { isOver: boolean; one: Unfinished }[] {
    return [...this.#held.values()].flatMap(({ record }) => {
      if (record.sent.length === 0 || !isSameThing(record.asked, thing)) return [];
      const { outcome, offer, money, until, untilIsEstimated } = standing(record, { now: this.#clock() });
      const isOver = outcome === "bought" || offer === "ended" || (offer === "open" && !isUnderAgreement(record));
      return isOver && until === undefined
        ? []
        : [{ isOver, one: { h: record.h, outcome, money, ...given({ until, untilIsEstimated }) } }];
    });
  }

  forget(h: string): void {
    const held = this.#held.get(h.toLowerCase());
    if (held === undefined) return;
    const { outcome, until, untilIsEstimated } = standing(held.record, { now: this.#clock() });
    if (until !== undefined || (held.running && outcome !== "bought")) {
      const time = until && sayUntil({ until, ...given({ untilIsEstimated }) });
      const still = time === undefined ? "is being made" : `can still be taken until ${time}`;
      throw failed("would-forget", `a payment for the H ${held.record.h} ${still}`);
    }
    this.#held.delete(held.record.h);
  }
}

/**
 * Why nothing is sent though a payment is held: it is with the signer, or signed and never sent, and this call names
 * another price. A call that names none means the price that was shown first, and under an agreement none at all.
 */
export function heldBack({ record, pending }: Purchase, pays: string | undefined): string | undefined {
  // Where another may be signed, one that is still with the signer is overtaken.
  if (pending === undefined || !(pending.act || pending.isOnce)) return undefined;
  const { price, act } = pending;
  if (price.id === (pays ?? (isUnderAgreement(record) ? undefined : record.price))) return undefined;
  const [is, drops] = act
    ? ["is signed and not sent yet", "once its time is over `forget` drops it"]
    : ["is with the signer", "`forget` drops it"];
  const how = `To make it, name its price in \`pays\`: ${price.id}; ${drops}`;
  return `nothing was sent: the payment of ${amountOf(price)} ${is}. ${how}`;
}
