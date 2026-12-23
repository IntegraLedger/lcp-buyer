// What is written into a purchase's record, and when. Each function gives a new record, one change later.
import type { Answer } from "./answers.js";
import { given } from "./http.js";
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

/** Whether one record of a purchase is later than another: more was signed in it, or as much, and more has changed. */
export const isLater = (one: PurchaseRecord, other: PurchaseRecord): boolean =>
  (one.sent.length - other.sent.length || one.change - other.change) > 0;

/** Something was signed. It counts as sent from now on, for a program can end before it knows. */
export const signedNow = (record: PurchaseRecord, signed: Signed): PurchaseRecord =>
  changed(record, { sent: [...record.sent, { ...signed, unanswered: true, inHand: false }] });

/** It is sent again: what had no answer until now was perhaps received. */
export const sentAgain = (record: PurchaseRecord, at: number): PurchaseRecord => {
  const { unanswered, inHand } = record.sent[at]!;
  return changed(record, withSent(record, at, { unanswered: true, inHand: inHand || unanswered }));
};

/** The word on a payment made elsewhere, which only `off-chain` begins. */
function elsewhereNow(before: Word | undefined, word: Word): Word | undefined {
  if (before === "settled") return before;
  if (word === "off-chain") return word;
  return before === undefined || before === "not-taken" ? before : word;
}

/** The seller answered. `prices` is what it asks for now, when its answer says so. */
export function answeredNow(record: PurchaseRecord, at: number, answer: Answer, prices?: Price[]): PurchaseRecord {
  const { word, reason, reference, network, asks, offer } = answer;
  const before = record.sent[at]!;
  const stays = before.word === "settled" && word !== "settled";
  const elsewhere = before.does === "agrees" ? elsewhereNow(before.elsewhere, word) : undefined;
  const { sent } = withSent(record, at, {
    unanswered: false,
    inHand: before.inHand || IN_HAND.includes(word),
    ...given(stays ? { elsewhere } : { word, reference, network, elsewhere }),
  });
  // Nothing is ever signed for longer than was shown, so of what was shown the shortest is kept.
  const shown = new Map(record.prices.map(({ id, seconds }) => [id, seconds ?? Infinity]));
  const now = prices?.map((one) => {
    const seconds = Math.min(one.seconds ?? Infinity, shown.get(one.id) ?? Infinity);
    return Number.isFinite(seconds) ? { ...one, seconds } : one;
  });
  return changed(record, {
    sent,
    said: { word, ...given({ reason }) },
    ...given({ asks, offer, prices: now }),
  });
}
