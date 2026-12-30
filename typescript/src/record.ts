// A purchase's record: what may take the place of what, and what is written into it when. Each change gives a new
// record, one change later.
import { canonicalJson } from "@integraledger/lcp-core";
import type { Answer } from "./answers.js";
import type { Price, PurchaseRecord, Sent, Signed, Word } from "./types.js";
import { given, must } from "./values.js";

/** The words by which a seller says that it has a payment in hand. */
const IN_HAND: Word[] = ["still-working", "off-chain", "proof-needed", "stopped"];

/**
 * Whether the agreement was made first, and the seller asks for its payment under it. Only what it asks for there is a
 * price then, and no more the offer that led to it.
 */
export const isUnderAgreement = ({ asks }: PurchaseRecord): boolean => asks !== undefined;

const changed = (record: PurchaseRecord, change: Partial<PurchaseRecord>): PurchaseRecord => ({
  ...record,
  ...change,
  change: record.change + 1,
});

const withSent = ({ sent }: PurchaseRecord, at: number, change: Partial<Sent>) => ({
  sent: sent.map((one, i) => (i === at ? { ...one, ...change } : one)),
});

/** Something signed is the same in two records when it is presented by the same headers. */
const isSame = (one: Sent, other: Sent): boolean => canonicalJson(one.headers) === canonicalJson(other.headers);

/**
 * Whether a record knows all that was signed in another of the same purchase, and what of it was taken. Only then may
 * it take the other's place, in memory or in a store: a payment that is forgotten is paid again.
 */
export const knows = (record: PurchaseRecord, other: PurchaseRecord): boolean =>
  other.sent.every((one) =>
    record.sent.some((own) => isSame(own, one) && (own.word === "settled" || one.word !== "settled")),
  );

/**
 * What is known from a record in memory and one that is given: the later of them, or both where each knows what the
 * other does not.
 */
export function together(held: PurchaseRecord, other: PurchaseRecord): PurchaseRecord {
  if (knows(other, held) && (!knows(held, other) || other.change >= held.change)) return other;
  const unknown = other.sent.filter((one) => !knows(held, { ...other, sent: [one] }));
  if (unknown.length === 0) return held;
  const known = held.sent.filter((own) => !unknown.some((one) => isSame(one, own)));
  return changed(held, { sent: [...known, ...unknown] });
}

/** The record without something that was signed and never sent: what a store has of the same H goes before it. */
export const without = (record: PurchaseRecord, one: Sent): PurchaseRecord =>
  changed(record, { sent: record.sent.filter((own) => !isSame(own, one)) });

/** What was sent first, second and so on, by its place in the record. */
export const sentAt = ({ sent }: PurchaseRecord, at: number): Sent =>
  must(sent[at], `payment at place ${at} of the record`);

/** Something was signed. It counts as sent from now on, for a program can end before it knows. */
export const signedNow = (record: PurchaseRecord, signed: Signed): PurchaseRecord =>
  changed(record, { sent: [...record.sent, { ...signed, unanswered: true, inHand: false }] });

/** It is sent again: what had no answer until now was perhaps received. */
export const sentAgain = (record: PurchaseRecord, at: number): PurchaseRecord => {
  const { unanswered, inHand } = sentAt(record, at);
  return changed(record, withSent(record, at, { unanswered: true, inHand: inHand || unanswered }));
};

/**
 * The word on a payment made elsewhere. `off-chain` begins it, and so does `settled` once the seller has asked for a
 * payment or has had one in hand, or once the agreement had an answer that was lost, or that said to wait: another
 * process may have paid since. Without any of these, a seller that settles gives its goods for the agreement alone.
 */
function elsewhereNow(record: PurchaseRecord, before: Word | undefined, word: Word): Word | undefined {
  const { sent } = record;
  if (before === "settled") return before;
  const mayBeAsked = sent.some(({ does, inHand, word: last }) => does === "agrees" && inHand && last !== "settled");
  const owed = isUnderAgreement(record) || mayBeAsked || sent.some(({ elsewhere }) => elsewhere !== undefined);
  if (word === "off-chain" || (word === "settled" && owed)) return word;
  return before === undefined || before === "not-taken" ? before : word;
}

/** Nothing is ever signed for longer than was shown: of what was shown or signed of a price, the shortest is kept. */
const shortest = ({ sent, prices: before }: PurchaseRecord, prices: Price[]): Price[] =>
  prices.map((one) => {
    const same = [one, ...before, ...sent.map(({ price }) => price)].filter(({ id }) => id === one.id);
    const seconds = Math.min(...same.map((price) => price.seconds ?? Infinity));
    return Number.isFinite(seconds) ? { ...one, seconds } : one;
  });

/**
 * The seller made its offer again while it is open: that is what is shown now, and what `accept` takes. A payment
 * goes to the address that made the offer, so the two change together.
 */
export function offeredAgain(
  record: PurchaseRecord,
  { offer, prices: made, request }: Pick<PurchaseRecord, "offer" | "prices" | "request">,
): PurchaseRecord {
  const prices = shortest(record, made);
  return changed(record, { offer, prices, request, price: must(prices[0], "price").id });
}

/** The seller answered. `prices` is what it asks for now, when its answer says so. */
export function answeredNow(record: PurchaseRecord, at: number, answer: Answer, prices?: Price[]): PurchaseRecord {
  const { word, reason, reference, network, asks, offer } = answer;
  const before = sentAt(record, at);
  const stays = before.word === "settled" && word !== "settled";
  const elsewhere = before.does === "agrees" ? elsewhereNow(record, before.elsewhere, word) : undefined;
  const { sent } = withSent(record, at, {
    unanswered: false,
    inHand: before.inHand || IN_HAND.includes(word),
    ...given(stays ? { elsewhere } : { word, reference, network, elsewhere }),
  });
  // A card's payment ends when the seller's request does, whatever was shown before.
  const now = prices && (asks === undefined ? shortest(record, prices) : prices);
  return changed(record, {
    sent,
    said: { word, ...given({ reason }) },
    ...given({ asks, offer, prices: now }),
  });
}
