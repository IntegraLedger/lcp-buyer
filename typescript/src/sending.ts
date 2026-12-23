// Sends what was signed, and the same again while the purchase is in hand, until it stands otherwise or the time is over.
import { readAnswer, type Answer } from "./answers.js";
import type { End, Wait } from "./end.js";
import { messageOf, send, type Fetch } from "./http.js";
import type { PaymentProtocol } from "./protocol.js";
import { answeredNow, sentAgain, sentAt } from "./record.js";
import { PROOF_HEADER, makeProof } from "./signatures.js";
import { standing } from "./standing.js";
import type { Price, PurchaseRecord, Signer } from "./types.js";

export interface Sending {
  fetch: Fetch;
  clock: () => number;
  wait: Wait;
  end: End;
  /** The key that signed, for a proof of control. */
  signer: Signer;
  protocol: PaymentProtocol;
  /** What the seller's latest answer asks for, as prices this buyer pays. */
  pricesIn: (record: PurchaseRecord, answer: Answer) => Price[] | undefined;
  /** Keeps a record in memory, and gives it to `save`. */
  keep: (record: PurchaseRecord) => Promise<void>;
}

export interface Known {
  answer?: Answer;
  response?: Response;
  /** Why there was no answer. */
  silence?: string;
  unsaved?: string;
}

const DAY = 86_400_000;

/**
 * Once something has been sent nothing here throws: whatever goes wrong is told as a purchase that is not finished.
 *
 * What was sent goes again as it went, and with a proof of control only once the seller asks for one. It holds the link that
 * its offer alone had, which no ledger shows, so a seller can tell it from a stranger's copy.
 */
export async function sendUntilKnown(
  sending: Sending,
  begun: PurchaseRecord,
  at: number,
  first: boolean,
): Promise<Known> {
  const { fetch, clock, wait, end, signer, protocol, pricesIn, keep } = sending;
  let record = begun;
  let sellersClock = 0;
  let proofs = 0;
  let pause = wait.first;
  let known: Known = {};

  for (let again = !first; ; again = true) {
    if (again) {
      const before = record;
      record = sentAgain(record, at);
      // Before anything is sent the store is asked, for another process may have gone on with this purchase. Later it is told when
      // what was answered is in doubt again, for a program can end before it knows.
      const kept = () => end.within(() => keep(record));
      if (known.answer === undefined && known.silence === undefined) await kept();
      else if (!sentAt(before, at).unanswered && sentAt(before, at).word !== "settled") await kept().catch(() => {});
    }
    const { headers: presents } = sentAt(record, at);
    let answer: Answer | undefined;
    let response: Response | undefined;
    try {
      const headers = { ...presents };
      if (proofs > 0) {
        const now = new Date(clock() + sellersClock);
        headers[PROOF_HEADER] = await end.within(() => makeProof(signer, record.h, now));
      }
      const got = await end.within((signal) => send(fetch, record.request, headers, signal));
      answer = await end.within((signal) => readAnswer(protocol, got, record.h, sentAt(record, at), clock(), signal));
      response = got;
    } catch (error) {
      known = { ...known, silence: messageOf(error) };
    }

    if (answer !== undefined && response !== undefined) {
      record = answeredNow(record, at, answer, pricesIn(record, answer));
      const unsaved = await end.within(() => keep(record)).then(() => undefined, messageOf);
      known = { answer, response, ...(unsaved === undefined ? {} : { unsaved }) };
      if (answer.word === "proof-needed") {
        // Once more, by the seller's own clock where its answer gives one that is not far from ours.
        const ahead = Date.parse(response.headers.get("date") ?? "") - clock();
        if (Math.abs(ahead) < DAY) sellersClock = ahead;
        if (++proofs > 1) return known;
        continue;
      }
      if (standing(record).outcome !== "still-working" && answer.goods !== "not-ready") return known;
    }
    await end.sleep(pause);
    if (end.reached) return known;
    pause = Math.min(pause * 2, wait.most);
  }
}
