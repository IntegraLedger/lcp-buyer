// What a seller's answer to a payment says of the sale.
import { writeHashHex } from "@integraledger/lcp-core";
import { readAsks } from "./card.js";
import { jsonInBody, reasonIn, textIn } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import { TABLE } from "./shared.js";
import type { Asks, Row } from "./types.js";

/** The rows of the shared table that an answer to a payment can say, each by its word in `LCP-Outcome`. */
const ROWS = [
  "agreed",
  "not-taken",
  "seller-refused",
  "still-working",
  "off-chain",
  "proof-needed",
  "stopped",
  "settled",
  "ended",
] as const satisfies Row[];
export type AnswerRow = (typeof ROWS)[number];

export interface Answer {
  row: AnswerRow;
  reason?: string;
  /** What the seller names: the agreement's transaction in the row `agreed`, and otherwise the payment. */
  transaction?: string;
  network?: string;
  goods?: "here" | "gone" | "not-ready";
  /** What the seller asks for, in the row `agreed`. */
  asks?: Asks;
  /** The seller's offer for the same H, when the answer brings it again. */
  offer?: unknown;
}

const given = <T extends object>(values: T): { [K in keyof T]?: NonNullable<T[K]> } =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as never;

/**
 * A seller that sends `LCP-Outcome` says the sale's state plainly. For one that does not, the protocol's own receipt is
 * read, and whatever is not plain is `still-working`. A refusal is plain only for a payment sent exactly once: to one sent
 * again, the first may be the reason for it.
 *
 * It reads the body, but for the two answers whose body is the seller's own: what was bought, and the seller's refusal.
 */
export async function readAnswer(
  protocol: PaymentProtocol,
  response: Response,
  h: string,
  sentOnce: boolean,
): Promise<Answer> {
  const word = response.headers.get(TABLE.header);
  const { payment, transaction, network, reason } = protocol.readReceipt(response);
  if (word === "seller-refused") return { row: word };
  if (word === "settled" || (word === null && payment === "taken")) {
    const goods =
      word === null ? "here" : response.status === 410 ? "gone" : response.status === 503 ? "not-ready" : "here";
    return { row: "settled", goods, ...given({ transaction, network }) };
  }

  const body = await jsonInBody(response);
  const said = reason ?? reasonIn(body);
  if (word === "agreed") {
    const agreement = transaction ?? textIn(body["agreement"]);
    return { row: word, asks: readAsks(response), ...given({ reason: said, transaction: agreement, network }) };
  }
  const read = protocol.readOffer(response);
  const offer = read.is === "offer" && writeHashHex(read.h) === h ? read.offer : undefined;
  if (word !== null) {
    const row = ROWS.find((one) => one === word);
    if (row !== undefined) return { row, ...given({ reason: said, offer }) };
    return {
      row: "still-working",
      reason: `the seller's ${TABLE.header} is a word this package does not know: ${word}`,
    };
  }
  if (payment === "refused" && sentOnce) {
    return { row: offer === undefined ? "ended" : "not-taken", ...given({ reason: said, offer }) };
  }
  return { row: "still-working", reason: said ?? `the seller answered ${response.status}` };
}
