// What a seller's answer to something that was sent says of it.
import { writeHashHex } from "@integraledger/lcp-core";
import { readAsks } from "./card.js";
import { jsonInBody, reasonIn } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import { TABLE } from "./shared.js";
import type { Bought, Json, Price, PurchaseRecord, Sent, Word } from "./types.js";
import { given, textIn } from "./values.js";

export interface Answer {
  word: Word;
  reason?: string;
  /** The seller's name for what was sent: a transaction, or a card's payment. */
  reference?: string;
  network?: string;
  goods?: Bought["goods"];
  /** What the seller asks for under the agreement, when it says that this stands. */
  asks?: PurchaseRecord["asks"];
  prices?: Price[];
  /** The seller's offer for the same H, when the answer brings it again. */
  offer?: Json;
}

const isWord = (word: string): word is Word => Object.hasOwn(TABLE.payment, word);

/** By MPP a 410 would say that nothing was settled, so there a 409 says that the goods are gone. */
function goodsIn({ status }: Response): Bought["goods"] {
  if (status === 410 || status === 409) return "gone";
  if (status === 503) return "not-ready";
  return status < 400 ? "here" : "not-given";
}

/**
 * A seller that sends `LCP-Outcome` says plainly how the sale stands. For one that does not, the protocol's own
 * receipt is read, and whatever is not plain is `still-working`. There a refusal is plain only when every earlier
 * sending was answered: otherwise the first may be the reason for it.
 *
 * It reads the body, but for the two answers whose body is the seller's own: what was bought, and the seller's
 * refusal. `now` is the present time in milliseconds, for a seller that does not say when it answered.
 */
export async function readAnswer(
  protocol: PaymentProtocol,
  response: Response,
  h: string,
  { does, inHand }: Sent,
  now = Date.now(),
  signal?: AbortSignal,
): Promise<Answer> {
  const said = response.headers.get(TABLE.header);
  const { payment, reference, network, reason: written } = protocol.readReceipt(response);
  const agrees = does === "agrees" && response.status >= 400;
  const word: Word | undefined =
    said !== null ? (isWord(said) ? said : undefined) : payment !== "taken" ? undefined : agrees ? "agreed" : "settled";
  if (word === "settled") {
    const goods = goodsIn(response);
    if (goods === "here") return { word, goods, ...given({ reference, network }) };
    // What is no goods can say why, and which payment settled the sale: an error of MPP's carries no receipt.
    const body = await jsonInBody(response.clone(), signal);
    const named = reference ?? textIn(body["transaction"]);
    return { word, goods, ...given({ reason: written ?? reasonIn(body), reference: named, network }) };
  }

  const body = await jsonInBody(word === "seller-refused" ? response.clone() : response, signal);
  const reason = written ?? reasonIn(body);
  // Said of a payment, `agreed` asks for no other one: the first is not refused.
  if (word === "agreed" && does !== "pays") {
    return {
      word,
      ...readAsks(response, now),
      ...given({
        reason,
        reference: does === "agrees" ? (reference ?? textIn(body["agreement"])) : undefined,
        network,
      }),
    };
  }
  const read = protocol.readOffer(response, now);
  const offer = read.is === "offer" && writeHashHex(read.h) === h ? read.offer : undefined;
  if (word !== undefined) return { word, ...given({ reason, offer }) };
  if (said !== null) {
    return {
      word: "still-working",
      reason: `the seller's ${TABLE.header} is a word this package does not know: ${said}`,
    };
  }
  if (payment === "refused" && !inHand)
    return { word: offer === undefined ? "ended" : "not-taken", ...given({ reason, offer }) };
  return { word: "still-working", reason: reason ?? `the seller answered ${response.status}` };
}
