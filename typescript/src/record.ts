// A purchase's record: what makes one that can be read, what may take the place of what, and what is written into it when. Each
// change gives a new record, one change later.
import { canonicalJson, decodeBase64, hashAtr, writeHashHex } from "@integraledger/lcp-core";
import type { Answer } from "./answers.js";
import { given, isObject, must } from "./http.js";
import { protocolNamed } from "./offers.js";
import type { Price, PurchaseRecord, Sent, Signed, Word } from "./types.js";

/** The words by which a seller says that it has a payment in hand. */
const IN_HAND: Word[] = ["still-working", "off-chain", "proof-needed", "stopped"];

const changed = (record: PurchaseRecord, change: Partial<PurchaseRecord>): PurchaseRecord => ({
  ...record,
  ...change,
  change: record.change + 1,
});

const withSent = ({ sent }: PurchaseRecord, at: number, change: Partial<Sent>) => ({
  sent: sent.map((one, i) => (i === at ? { ...one, ...change } : one)),
});

/** A record that was kept elsewhere, or an error that says why this version of the package cannot go by it. */
export function recordIn(kept: unknown): PurchaseRecord {
  if (!isObject(kept) || kept["version"] !== 2) {
    throw new Error("this is not a purchase record that this version of the package can read");
  }
  const record = kept as unknown as PurchaseRecord;
  protocolNamed(record.protocol);
  if (writeHashHex(hashAtr(decodeBase64(record.agreement.bytes))) !== record.h) {
    throw new Error("the record's agreement is not the one its H names");
  }
  return record;
}

/** Something signed is the same in two records when it is presented by the same headers. */
const isSame = (one: Sent, other: Sent): boolean => canonicalJson(one.headers) === canonicalJson(other.headers);

/**
 * Whether a record knows all that was signed in another of the same purchase, and what of it was taken. Only then may it take
 * the other's place, in memory or in a store: a payment that is forgotten is paid again.
 */
export const knows = (record: PurchaseRecord, other: PurchaseRecord): boolean =>
  other.sent.every((one) =>
    record.sent.some((own) => isSame(own, one) && (own.word === "settled" || one.word !== "settled")),
  );

/** What is known from a record in memory and one that is given: the later of them, or both where each knows what the other does not. */
export function together(held: PurchaseRecord, given: PurchaseRecord): PurchaseRecord {
  if (knows(given, held) && (!knows(held, given) || given.change >= held.change)) return given;
  const unknown = given.sent.filter((one) => !knows(held, { ...given, sent: [one] }));
  if (unknown.length === 0) return held;
  const known = held.sent.filter((own) => !unknown.some((one) => isSame(one, own)));
  return changed(held, { sent: [...known, ...unknown] });
}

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
 * The word on a payment made elsewhere. `off-chain` begins it, and so does `settled` once the seller has asked for a payment or
 * has had one in hand: without either, a seller that settles gives its goods for the agreement alone.
 */
function elsewhereNow({ asks, sent }: PurchaseRecord, before: Word | undefined, word: Word): Word | undefined {
  if (before === "settled") return before;
  const owed = asks !== undefined || sent.some(({ elsewhere }) => elsewhere !== undefined);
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
 * The seller made its offer again while it is open: that is what is shown now, and what `accept` takes. A payment goes to
 * the address that made the offer, so the two change together.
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
