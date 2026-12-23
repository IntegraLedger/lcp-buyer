// Sends what was signed, and the same again while it is in hand, until there is an outcome or the wait is over.
import { readAnswer, type Answer, type AnswerRow } from "./answers.js";
import { messageOf, send, type Fetch } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import { PROOF_HEADER, makeProof } from "./signatures.js";
import type { Signed, Signer, StoredRequest } from "./types.js";

/** How long to wait for an outcome in all, and how often to send the same payment again, in seconds. */
export interface Wait {
  total: number;
  /** The wait before the second sending. Each later one is twice the one before. */
  first: number;
  /** The longest wait between two sendings. */
  most: number;
}
export const WAIT: Wait = { total: 300, first: 2, most: 30 };

export interface Sending {
  fetch: Fetch;
  clock: () => number;
  wait: Wait;
  signal?: AbortSignal | undefined;
  /** The key that signed, for a proof of control. */
  signer: Signer;
  protocol: PaymentProtocol;
  request: StoredRequest;
  h: string;
  signed: Signed;
  /** Whether it is sent for the first time ever, and otherwise what the seller last said of the sale, if anything is known. */
  first: boolean;
  last?: AnswerRow | undefined;
}

const sleep = (seconds: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, seconds * 1000);
    signal.addEventListener("abort", done);
  });

/** Whether an answer leaves the payment in hand, so that it is sent again. */
const inHand = ({ row, goods }: Answer): boolean =>
  row === "still-working" || row === "off-chain" || (row === "settled" && goods === "not-ready");

/**
 * Once something has been sent nothing here throws: whatever goes wrong is told as a purchase that is not finished.
 *
 * A payment on a ledger is public, so sending it again goes with a proof of control. An agreement buys nothing, and a
 * card's payment stands where no stranger can copy it: they go again as they went, unless the seller asks for a proof.
 */
export async function sendUntilKnown(sending: Sending): Promise<{ answer: Answer; response?: Response }> {
  const { fetch, clock, wait, signer, protocol, request, h, signed, first, last } = sending;
  const over = AbortSignal.any([AbortSignal.timeout(wait.total * 1000), ...(sending.signal ? [sending.signal] : [])]);
  const byCard = signed.does === "pays-by-card";
  // Whether money may have moved that no ledger shows. A seller may then say `ended` of a sale that a card has settled.
  let inDoubt =
    signed.does !== "pays" && (last === "off-chain" || last === "stopped" || (byCard && !first && last !== "ended"));
  let sellersClock = 0;
  let refusedProofs = 0;
  let pause = wait.first;
  let known: { answer: Answer; response?: Response } = {
    answer: { row: "still-working", reason: "there was no answer from the seller in the time this agent waits" },
  };

  for (let sent = 0; ; sent++) {
    const alone = first && sent === 0;
    const headers = { ...signed.headers };
    if (!alone && (signed.does === "pays" || refusedProofs > 0)) {
      try {
        headers[PROOF_HEADER] = await makeProof(signer, h, new Date(clock() + sellersClock));
      } catch (error) {
        // The signer is not asked again and again: the purchase can be continued once it signs.
        const reason = `the signer made no proof that it holds the key that paid: ${messageOf(error)}`;
        return { answer: { row: "still-working", reason } };
      }
    }
    // The wait ends a request that has no answer yet, and never the body of an answer that is given back.
    const waiting = new AbortController();
    const end = () => waiting.abort(over.reason);
    over.addEventListener("abort", end);
    try {
      if (over.aborted) return known;
      const response = await send(fetch, request, headers, waiting.signal);
      const answer = await readAnswer(protocol, response, h, alone);
      inDoubt ||= answer.row === "off-chain";
      if (answer.row === "ended" && inDoubt) answer.row = "stopped";
      known = { answer, response };
      if (answer.row === "proof-needed" && refusedProofs === 0) {
        // Once more, by the seller's own clock where its answer gives it.
        const date = Date.parse(response.headers.get("date") ?? "");
        if (!Number.isNaN(date)) sellersClock = date - clock();
        refusedProofs++;
        continue;
      }
      if (!inHand(answer)) return known;
    } catch (error) {
      if (inHand(known.answer) && known.answer.row !== "settled" && !over.aborted) {
        known = { answer: { row: "still-working", reason: messageOf(error) } };
      }
    } finally {
      over.removeEventListener("abort", end);
    }
    inDoubt ||= byCard;
    await sleep(pause, over);
    if (over.aborted) return known;
    pause = Math.min(pause * 2, wait.most);
  }
}
