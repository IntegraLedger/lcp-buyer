// What makes a record that comes from elsewhere one that can be gone by. What this package goes by is held to its
// form before anything of it is used, and what it asks a buyer to pay is held against the offer in it. That finds a
// record that was spoiled, and none that somebody made up: whoever can write to a store can have a buyer pay.
import { decodeBase64, hashAtr, writeHashHex } from "@integraledger/lcp-core";
import { pricesUnder } from "./card.js";
import { failed } from "./errors.js";
import { protocolNamed } from "./offers.js";
import { READER } from "./payers.js";
import { TABLE } from "./shared.js";
import type { Price, PurchaseRecord } from "./types.js";
import { given, isObject } from "./values.js";

/** Refuses a value that is not what stands at this place of a record. */
type Check = (value: unknown, at: string) => void;

const wrongType = (at: string) =>
  failed("wrong-type", `in this purchase record \`${at}\` is absent, or is of another type than it has to be`);
const badForm = (at: string, cause?: unknown) =>
  failed("bad-form", `in this purchase record \`${at}\` is not in its form`, { cause });

const ofType =
  (type: "string" | "boolean" | "number"): Check =>
  (value, at) => {
    if (typeof value !== type) throw wrongType(at);
  };
const text = ofType("string");
const whole: Check = (value, at) => {
  ofType("number")(value, at);
  if (!Number.isSafeInteger(value)) throw badForm(at);
};
/** A text in a form that `takes` takes: it gives false, or throws, for any other. */
const inForm =
  (takes: (value: string) => unknown): Check =>
  (value, at) => {
    text(value, at);
    try {
      if (takes(value as string) !== false) return;
    } catch (error) {
      throw badForm(at, error);
    }
    throw badForm(at);
  };
const time = inForm((value) => !Number.isNaN(Date.parse(value)));
const address = inForm((value) => URL.canParse(value));
const base64 = inForm(decodeBase64);
const oneOf = (...words: string[]) => inForm((value) => words.includes(value));
const word = oneOf(...Object.keys(TABLE.payment));

const object: Check = (value, at) => {
  if (!isObject(value)) throw wrongType(at);
};
const maybe =
  (check: Check): Check =>
  (value, at) => {
    if (value !== undefined) check(value, at);
  };
const orNull =
  (check: Check): Check =>
  (value, at) => {
    if (value !== null) check(value, at);
  };
const listOf =
  (check: Check): Check =>
  (value, at) => {
    if (!Array.isArray(value)) throw wrongType(at);
    value.forEach((one, i) => {
      check(one, `${at}[${i}]`);
    });
  };
/** An object whose members of these names are each as its check has it. Others can stand beside them. */
const holding =
  (checks: Record<string, Check>): Check =>
  (value, at) => {
    if (!isObject(value)) throw wrongType(at);
    for (const [name, check] of Object.entries(checks)) check(value[name], at === "" ? name : `${at}.${name}`);
  };

const price = holding({
  id: text,
  amount: text,
  currency: text,
  text: maybe(text),
  to: maybe(text),
  network: maybe(text),
  method: maybe(text),
  intent: text,
  seconds: maybe(whole),
  agreesOnly: ofType("boolean"),
  header: text,
  request: object,
});
const sent = holding({
  does: oneOf("agrees", "pays", "pays-by-card"),
  price,
  signer: text,
  until: maybe(time),
  untilIsEstimated: maybe(ofType("boolean")),
  unanswered: ofType("boolean"),
  inHand: ofType("boolean"),
  headers: (value, at) => {
    object(value, at);
    for (const [name, one] of Object.entries(value as object)) text(one, `${at}.${name}`);
  },
  word: maybe(word),
  reference: maybe(text),
  network: maybe(text),
  elsewhere: maybe(word),
});
const pair: Check = (value, at) => {
  listOf(text)(value, at);
  if ((value as unknown[]).length !== 2) throw wrongType(at);
};
const record = holding({
  change: whole,
  protocol: text,
  h: text,
  price: text,
  prices: listOf(price),
  sent: listOf(sent),
  asked: holding({ method: text, url: address, body: orNull(base64) }),
  request: holding({ method: text, url: address, headers: listOf(pair), body: orNull(base64) }),
  agreement: holding({ url: text, bytes: base64 }),
  offer: object,
  said: maybe(holding({ word, reason: maybe(text) })),
  asks: maybe(holding({ challenges: text, until: maybe(time) })),
});

/**
 * A price of a record, as the seller's own offer in it asks it, and for no longer than the record has it. What else
 * stands on it, such as a note of the developer's, is left. A seller can list one price more than once, to live for
 * so long and for so long.
 */
function asAsked(one: Price, asked: Price[]): Price {
  const life = one.seconds ?? Infinity;
  const same = asked.filter(({ id }) => id === one.id);
  const own =
    same.find(({ seconds }) => seconds === one.seconds) ?? same.find(({ seconds }) => life <= (seconds ?? Infinity));
  if (
    own === undefined ||
    !(["amount", "currency", "to", "network"] as const).every((name) => own[name] === one[name])
  ) {
    throw failed("disagree", "in this purchase record a price is not the one that the seller's own offer in it asks");
  }
  return one.seconds === undefined ? own : { ...own, seconds: one.seconds };
}

/** A record that was kept elsewhere, or an error that says why this version of the package cannot go by it. */
export function recordIn(kept: unknown): PurchaseRecord {
  if (!isObject(kept)) throw failed("wrong-type", "this is not a purchase record");
  if (kept["version"] !== 2) {
    throw failed("wrong-version", "this is not a purchase record that this version of the package can read");
  }
  record(kept, "");
  const { protocol, offer, prices, asks, agreement, request, h } = kept as unknown as PurchaseRecord;
  const by = protocolNamed(protocol);
  let asked: Price[];
  try {
    new Request(request.url, { method: request.method, headers: request.headers });
  } catch (error) {
    throw badForm("request", error);
  }
  // Under an agreement only what is asked for there is a price: the offer that led to it is gone by no more.
  try {
    if (asks === undefined) {
      // By MPP only a ledger's own part reads which network it is. Without it the record alone says that.
      const networks = new Map(prices.map(({ id, network }) => [id, network]));
      asked = by
        .prices(offer, READER)
        .flatMap(({ price }) =>
          price === undefined ? [] : [{ ...price, ...given({ network: price.network ?? networks.get(price.id) }) }],
        );
    } else asked = pricesUnder(asks.challenges);
  } catch (error) {
    throw badForm(asks === undefined ? "offer" : "asks", error);
  }
  if (writeHashHex(hashAtr(decodeBase64(agreement.bytes))) !== h) {
    throw failed("disagree", "the record's agreement is not the one its H names");
  }
  return { ...(kept as unknown as PurchaseRecord), prices: prices.map((one) => asAsked(one, asked)) };
}
