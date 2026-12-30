// Sends what was signed, and the same again while the purchase is in hand, until it stands otherwise or the time is
// over.
import { readAnswer, type Answer } from "./answers.js";
import type { End, Wait } from "./end.js";
import { send, type Fetch } from "./http.js";
import type { Prover } from "./ledger.js";
import type { PaymentProtocol } from "./protocol.js";
import { answeredNow, sentAgain, sentAt } from "./record.js";
import { PROOF_HEADER, makeProof } from "./signatures.js";
import { standing } from "./standing.js";
import type { Price, PurchaseRecord } from "./types.js";
import { given, messageOf } from "./values.js";

export interface Sending {
  fetch: Fetch;
  clock: () => number;
  wait: Wait;
  end: End;
  /** Whoever signs a proof of control for what is sent, where this buyer has an account there whose key can. */
  prover: Prover | undefined;
  protocol: PaymentProtocol;
  /** What the seller's latest answer asks for, as prices this buyer pays. */
  pricesIn: (record: PurchaseRecord, answer: Answer) => Price[] | undefined;
  /** Keeps a record in memory, and gives it to `save`. */
  keep: (record: PurchaseRecord) => Promise<void>;
}

export interface Known {
  answer?: Answer;
  response?: Response;
  /** Why: the seller's reason, or why it gave no answer, and what went wrong here beside it. */
  reason?: string;
  unsaved?: string;
}

const DAY = 86_400_000;
const also = (reason: string | undefined, more: string) => (reason === undefined ? more : `${reason}; ${more}`);

/**
 * Once something has been sent nothing here throws: whatever goes wrong is told as a purchase that is not finished.
 *
 * What was sent goes again as it went, and with a proof of control only once the seller asks for one. It holds the
 * link that its offer alone had, which no ledger shows, so a seller can tell it from a stranger's copy.
 */
export async function sendUntilKnown(
  sending: Sending,
  begun: PurchaseRecord,
  at: number,
  first: boolean,
): Promise<Known> {
  const { fetch, clock, wait, end, prover, protocol, pricesIn, keep } = sending;
  let record = begun;
  let sellersClock = 0;
  let isProofAsked = false;
  let proof: string | undefined;
  let pause = wait.first;
  let known: Known = {};

  /** What goes again is in doubt from then on, and is kept so before it goes: a program can end before it knows. */
  const doubt = () => {
    const { unanswered, word } = sentAt(record, at);
    record = sentAgain(record, at);
    return !unanswered && word !== "settled";
  };
  const again = async () => {
    if (doubt()) await end.within(() => keep(record)).catch(() => {});
  };
  // Before anything is sent the store is asked, for another process may have gone on with this purchase. It may fail
  // here alone.
  if (!first) {
    doubt();
    await end.within(() => keep(record));
  }

  for (;;) {
    const { headers: presents } = sentAt(record, at);
    let answer: Answer | undefined;
    let response: Response | undefined;
    try {
      const headers = { ...presents, ...(proof !== undefined && { [PROOF_HEADER]: proof }) };
      const got = await end.within((signal) => send(fetch, record.request, headers, signal));
      answer = await end.within((signal) => readAnswer(protocol, got, record.h, sentAt(record, at), clock(), signal));
      response = got;
    } catch (error) {
      known = { ...known, reason: known.answer?.reason ?? messageOf(error) };
    }

    if (answer !== undefined && response !== undefined) {
      let prices: Price[] | undefined;
      let { reason } = answer;
      try {
        prices = pricesIn(record, answer);
      } catch (error) {
        // The developer's own `choose`: it has chosen none.
        prices = [];
        reason = also(reason, `\`choose\` threw at the prices in the seller's answer: ${messageOf(error)}`);
      }
      record = answeredNow(record, at, answer, prices);
      const unsaved = await end.within(() => keep(record)).then(() => undefined, messageOf);
      known = { answer, response, ...given({ reason, unsaved }) };
      if (answer.word === "proof-needed") {
        if (prover === undefined) {
          const lacks = "this buyer has no key or setting that proves on that ledger that it paid";
          return { ...known, reason: also(reason, lacks) };
        }
        // Once more, by the seller's own clock where its answer gives one that is not far from ours.
        const ahead = Date.parse(response.headers.get("date") ?? "") - clock();
        if (Math.abs(ahead) < DAY) sellersClock = ahead;
        if (isProofAsked) return known;
        isProofAsked = true;
      } else if (standing(record, { now: clock() }).outcome !== "still-working" && answer.goods !== "not-ready") {
        return known;
      }
    }
    if (answer?.word !== "proof-needed") {
      await end.sleep(pause);
      if (end.reached) return known;
      pause = Math.min(pause * 2, wait.most);
    }
    if (isProofAsked && prover !== undefined) {
      const now = new Date(clock() + sellersClock);
      try {
        proof = await end.within(() => makeProof(prover, record.h, now));
      } catch (error) {
        // The seller has asked for one, so nothing goes again without it.
        return { ...known, reason: also(known.reason, messageOf(error)) };
      }
    }
    await again();
  }
}
