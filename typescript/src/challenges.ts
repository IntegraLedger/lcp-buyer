// The challenges of the Payment protocol, MPP, in a seller's answer: for a ledger's payment (mpp.ts) and for a card's
// (card.ts).
import {
  HEADERS,
  SCHEME,
  decodeChallengeHeader,
  decodeRequest,
  type Challenge,
} from "@integraledger/lcp/protocols/mpp";
import type { Price } from "./types.js";
import { given, textIn } from "./values.js";

/** The parts of a header's value between the commas that stand outside a quoted string. */
function parts(value: string): string[] {
  const found: string[] = [];
  let quoted = false;
  let from = 0;
  for (let at = 0; at < value.length; at++) {
    const c = value[at];
    if (quoted && c === "\\") at++;
    else if (c === '"') quoted = !quoted;
    else if (c === "," && !quoted) {
      found.push(value.slice(from, at));
      from = at + 1;
    }
  }
  found.push(value.slice(from));
  return found.map((part) => part.trim()).filter((part) => part !== "");
}

/**
 * Every Payment challenge of an answer, in the seller's order. One header can hold several challenges, of several
 * schemes (RFC 9110, section 11.6.1). One that cannot be read asks for nothing here, and may name an agreement all
 * the same.
 */
export function challengesIn(response: Response): { challenges: Challenge[]; unreadable: { opaque?: string }[] } {
  const written: string[] = [];
  for (const part of parts(response.headers.get(HEADERS.challenge) ?? "")) {
    // A part that is not `name=…` begins with a scheme, and so begins a challenge.
    const goesOn = written.length > 0 && /^[!#$%&'*+.^_`|~\w-]+\s*=/.test(part);
    if (goesOn) written.push(`${written.pop()}, ${part}`);
    else written.push(part);
  }
  const challenges: Challenge[] = [];
  const unreadable: { opaque?: string }[] = [];
  for (const one of written.filter((text) => text.toLowerCase().startsWith(`${SCHEME.toLowerCase()} `))) {
    try {
      challenges.push(decodeChallengeHeader(one));
    } catch {
      unreadable.push(given({ opaque: /[\s,]opaque\s*=\s*"([^"]*)"/i.exec(one)?.[1] }));
    }
  }
  return { challenges, unreadable };
}

/** What any challenge asks for, or undefined when it asks for no amount in a currency. */
export function termsIn(challenge: Challenge): Pick<Price, "amount" | "currency" | "header" | "request"> | undefined {
  const { header = HEADERS.credential } = challenge;
  const request = decodeRequest(challenge.request);
  const [amount, currency] = [textIn(request["amount"]), textIn(request["currency"])];
  return amount === undefined || currency === undefined ? undefined : { amount, currency, header, request };
}
