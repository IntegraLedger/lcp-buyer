// How a purchase stands. This is the one place that says anything of the money: every answer, the sending again, what is
// unfinished and what a restart takes up all come from here, and from the one table in shared/outcomes.json.
import { given } from "./http.js";
import { TABLE } from "./shared.js";
import type { Accepted, Bought, Money, PurchaseRecord, Sent, Sentence } from "./types.js";

type Fate = "taken" | "refused" | "in-doubt";

/** What has become of a payment, by the seller's word on it. Undefined for what moves no money: an agreement alone. */
export function fateOf({ does, unanswered, inHand, word, elsewhere }: Sent): Fate | undefined {
  if (does === "agrees") return elsewhere && TABLE.payment[elsewhere]["card-once-in-hand"];
  if (word === "settled") return "taken";
  if (unanswered || word === undefined) return "in-doubt";
  return TABLE.payment[word][does === "pays" ? "ledger" : inHand ? "card-once-in-hand" : "card"];
}

export interface Standing {
  outcome: Accepted["outcome"];
  offer?: "open" | "ended";
  money: Money;
  /** Until when something signed and not taken can still be used, in UTC. */
  until?: string;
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

/** How a purchase stands, from its record alone. */
export function standing(record: PurchaseRecord, options: StandingOptions = {}): Standing {
  const { now = Date.now(), goods, card = true, words } = options;
  const { sent, said, prices, asks } = record;
  const payments = sent.filter((one) => fateOf(one) !== undefined);
  const inDoubt = payments.filter((one) => fateOf(one) === "in-doubt");
  const taken = payments.some((one) => fateOf(one) === "taken");

  const money: Money = taken
    ? "moved"
    : payments.length === 0
      ? "not-moved"
      : inDoubt.length > 0
        ? "may-have-moved"
        : "not-taken";

  const bySale: { outcome: Standing["outcome"]; offer?: "open" | "ended" } =
    said === undefined ? { outcome: "still-working" } : TABLE.sale[said.word];
  const { outcome, offer } = ((): typeof bySale => {
    if (sent.length === 0) return { outcome: "agreement-offered", offer: "open" };
    if (sent.some(({ word }) => word === "settled")) return { outcome: "bought" };
    if (inDoubt.length === 0) return bySale;
    const atWork = bySale.outcome === "still-working" || inDoubt.some(({ unanswered }) => unanswered);
    return { outcome: atWork ? "still-working" : "stopped" };
  })();

  // What was signed can be used until its end, whatever the seller says of it. On a ledger, what one key signed in one token
  // stands for one another, so what was taken in one way ends the others of that way.
  const way = ({ signer, price }: Sent) => `${signer} ${price.network} ${price.currency}`.toLowerCase();
  const done = new Set(payments.filter((one) => one.does === "pays" && fateOf(one) === "taken").map(way));
  const usable = payments.filter(
    (one) =>
      one.does !== "agrees" && fateOf(one) !== "taken" && !done.has(way(one)) && Date.parse(one.until ?? "") > now,
  );
  const until = usable
    .map((one) => one.until)
    .sort()
    .at(-1);

  const say = (name: Sentence) => words?.[name] ?? TABLE.sentences[name];
  const own = record.request.headers.map(([name]) => name.toLowerCase());
  const sentences: Sentence[] = [];
  if (outcome === "agreement-offered") {
    sentences.push(outcome, ...(prices[0]?.agreesOnly ? ["agreement-first" as const] : []));
  } else if (outcome === "agreed") {
    sentences.push(
      ...(prices.length === 0 ? ["nothing-asked" as const] : card ? [outcome] : [outcome, "no-card" as const]),
    );
  } else if (outcome === "bought") {
    sentences.push(goods === undefined || goods === "here" ? outcome : `goods-${goods}`);
  } else if (offer === "ended") sentences.push(offer);
  else if (offer === "open") {
    const shown = prices.some(({ id }) => id === record.price);
    sentences.push(asks !== undefined ? "still-owed" : shown ? offer : "price-changed");
  } else sentences.push(outcome as "still-working" | "stopped");
  if (money === "may-have-moved") sentences.push(money);
  else if (until !== undefined) sentences.push("still-usable");
  if (offer === "open" && prices.some(({ header }) => own.includes(header.toLowerCase())))
    sentences.push("login-replaced");

  return {
    outcome,
    money,
    ...given({ offer, until }),
    next: sentences.map((name) => say(name).replace("{until}", until ?? "")).join(" "),
  };
}

/**
 * What is sent when a purchase is continued: what was taken, to collect the goods; or else what is in doubt; or else the last
 * thing signed for a ledger. A card's payment that was refused is never sent again.
 */
export function toSendAgain({ sent }: PurchaseRecord): number {
  const payment = (fate: Fate) => sent.findLastIndex((one) => fateOf(one) === fate);
  const onLedger = sent.findLastIndex(({ does }) => does !== "pays-by-card");
  return [payment("taken"), payment("in-doubt"), onLedger].find((at) => at >= 0) ?? -1;
}
