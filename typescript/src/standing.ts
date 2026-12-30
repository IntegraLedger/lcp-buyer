// How a purchase stands. This is the one place that says anything of the money: every answer, the sending again, what
// is unfinished and what a restart takes up all come from here, and from the one table in shared/outcomes.json.
import { isOnce } from "./payers.js";
import { isFeeOwn } from "./parts.js";
import { amountOf } from "./prices.js";
import { isUnderAgreement } from "./record.js";
import { TABLE } from "./shared.js";
import type { Accepted, Bought, Money, Price, PurchaseRecord, Sent, Sentence, Usable } from "./types.js";
import { given } from "./values.js";

type Fate = "taken" | "refused" | "in-doubt";

/** What has become of a payment, by the seller's word on it. Undefined for what moves no money: an agreement alone. */
export function fateOf({ does, unanswered, inHand, word, elsewhere }: Sent): Fate | undefined {
  if (does === "agrees") return elsewhere && TABLE.payment[elsewhere]["card-once-in-hand"];
  if (word === "settled") return "taken";
  if (unanswered || word === undefined) return "in-doubt";
  return TABLE.payment[word][does === "pays" ? "ledger" : inHand ? "card-once-in-hand" : "card"];
}

/** A time as a sentence has it. */
export const sayUntil = ({ until = "", untilIsEstimated }: Usable): string =>
  untilIsEstimated ? `about ${until}` : until;

/** How a purchase stands. `until` is that of something signed and not taken. */
export interface Standing extends Usable {
  outcome: Accepted["outcome"];
  offer?: "open" | "ended";
  money: Money;
  next: string;
}

export interface StandingOptions {
  /** The present time in milliseconds. */
  now?: number;
  /** Where the goods are, when an answer has just said so. */
  goods?: Bought["goods"];
  /** Whether this buyer has a way to pay by card. */
  card?: boolean;
  /** Other sentences for `next`, by the ones they replace. */
  words?: Partial<Record<Sentence, string>> | undefined;
}

/** The price of an agreement alone that was made and moved something, as it must where a ledger cannot move 0. */
export const madeFor = (record: PurchaseRecord): Price | undefined =>
  record.sent.find(
    ({ does, price, word }) =>
      does === "agrees" &&
      price.amount !== "0" &&
      (isUnderAgreement(record) || word === "agreed" || word === "settled"),
  )?.price;

function moneyOf(sent: Sent[]): Money {
  const fates = new Set(sent.map(fateOf));
  if (fates.has("taken")) return "moved";
  if (fates.has("in-doubt")) return "may-have-moved";
  return fates.has("refused") ? "not-taken" : "not-moved";
}

const isPast = ({ until }: Usable, now: number): boolean => Date.parse(until ?? "") <= now;

/** What can still be taken by a seller, whatever it says of it, but for its end. */
function usable(record: PurchaseRecord): Sent[] {
  // On a ledger, what one key signed in one token stands for one another, so what was taken in one way ends the others
  // of that way.
  const way = ({ signer, price }: Sent) => `${signer} ${price.network} ${price.currency}`.toLowerCase();
  const done = new Set(record.sent.filter((one) => one.does === "pays" && fateOf(one) === "taken").map(way));
  // An agreement alone counts where it moves something.
  return record.sent.filter((one) =>
    one.does === "agrees"
      ? one.price.amount !== "0" && madeFor(record) === undefined
      : fateOf(one) !== "taken" && !done.has(way(one)),
  );
}

/** The outcome, what has become of the offer, and the sentences that say why. */
type StandsAs = Pick<Standing, "outcome" | "offer"> & { says: Sentence[] };

function standsAs(
  record: PurchaseRecord,
  { now, goods = "here", card = true }: StandingOptions & { now: number },
): StandsAs {
  const { sent, said, prices } = record;
  if (sent.length === 0) return { outcome: "agreement-offered", offer: "open", says: offeredFor(prices[0]) };
  const bought: StandsAs = { outcome: "bought", says: [goods === "here" ? "bought" : `goods-${goods}`] };
  if (sent.some(({ word }) => word === "settled")) return bought;
  // An agreement alone that moves something is in doubt as a payment is, once it went and nothing came back.
  const working: StandsAs = { outcome: "still-working", says: ["still-working"] };
  if (usable(record).some(({ does, unanswered }) => does === "agrees" && unanswered)) return working;
  const bySale = TABLE.sale[said?.word ?? "still-working"];
  const inDoubt = sent.filter((one) => fateOf(one) === "in-doubt");
  if (inDoubt.length > 0) {
    const isAtWork = bySale.outcome === "still-working" || inDoubt.some(({ unanswered }) => unanswered);
    return isAtWork ? working : { outcome: "stopped", says: ["stopped"] };
  }
  if (bySale.outcome === "bought") return bought;
  if (!("offer" in bySale)) return { ...bySale, says: [bySale.outcome] };
  if (bySale.offer === "ended") return { ...bySale, says: ["ended"] };
  // Where one H is signed once, its offer is over for this buyer when what was signed is. That is no word on the money.
  const spent = isUnderAgreement(record) ? [] : sent.filter(isOnce);
  if (spent.length > 0 && spent.every((one) => isPast(one, now))) {
    const isEstimate = spent.some(({ untilIsEstimated }) => untilIsEstimated);
    const says: Sentence[] = isEstimate ? ["signed-once", "estimated"] : ["signed-once"];
    return { outcome: "payment-not-accepted", offer: "ended", says };
  }
  if (bySale.outcome === "agreed") {
    const moved: Sentence[] = madeFor(record) === undefined ? [] : ["agreement-moved"];
    const asked: Sentence[] = prices.length === 0 ? ["nothing-asked"] : card ? ["agreed"] : ["agreed", "no-card"];
    return { ...bySale, says: [...moved, ...asked] };
  }
  if (isUnderAgreement(record)) return { ...bySale, says: ["still-owed"] };
  return { ...bySale, says: [prices.some(({ id }) => id === record.price) ? "open" : "price-changed"] };
}

/** What an offer says of the price that is shown first. */
function offeredFor(first: Price | undefined): Sentence[] {
  const says: Sentence[] = ["agreement-offered"];
  if (first?.agreesOnly) says.push(first.amount === "0" ? "agreement-first" : "agreement-moves");
  if (first !== undefined && isFeeOwn(first.request)) says.push("own-fee");
  return says;
}

/** How a purchase stands, from its record alone. */
export function standing(record: PurchaseRecord, options: StandingOptions = {}): Standing {
  const { now = Date.now(), words } = options;
  const { prices, request } = record;
  const money = moneyOf(record.sent);
  const { outcome, offer, says } = standsAs(record, { ...options, now });
  const { until, untilIsEstimated } =
    usable(record)
      .filter((one) => Date.parse(one.until ?? "") > now)
      .sort((one, other) => Date.parse(one.until ?? "") - Date.parse(other.until ?? ""))
      .at(-1) ?? {};
  if (money === "may-have-moved") says.push(money);
  else if (until !== undefined) says.push("still-usable");
  const own = request.headers.map(([name]) => name.toLowerCase());
  if (offer === "open" && prices.some(({ header }) => own.includes(header.toLowerCase()))) says.push("login-replaced");

  const moves = madeFor(record) ?? prices[0];
  const said = (sentence: Sentence) =>
    sentenceOf(sentence, words)
      .replace("{until}", () => sayUntil(given({ until, untilIsEstimated })))
      .replace("{amount}", () => (moves === undefined ? "" : amountOf(moves)));
  return { outcome, money, ...given({ offer, until, untilIsEstimated }), next: says.map(said).join(" ") };
}

/** A sentence of the shared table, or the developer's own in its place. */
export const sentenceOf = (sentence: Sentence, words: StandingOptions["words"]): string =>
  words?.[sentence] ?? TABLE.sentences[sentence];

/**
 * What is sent when a purchase is continued: what was taken, to collect the goods; or else what is in doubt; or else
 * the last thing signed for a ledger. A card's payment that was refused is never sent again.
 */
export function toSendAgain({ sent }: PurchaseRecord): number {
  const payment = (fate: Fate) => sent.findLastIndex((one) => fateOf(one) === fate);
  const onLedger = sent.findLastIndex(({ does }) => does !== "pays-by-card");
  return [payment("taken"), payment("in-doubt"), onLedger].find((at) => at >= 0) ?? -1;
}
