// The buyer's flow: ask, accept, continue. It knows no protocol and no rail. What each answer says comes from the one
// table in shared/outcomes.json, which the seller's side is built from too.
import { decodeBase64, encodeBase64, readHashHex, writeHashHex } from "@integraledger/lcp-core";
import { formatUnits } from "viem";
import { LARGEST_AGREEMENT, agreementOf, fetchAgreement } from "./agreement.js";
import { messageOf, reasonInBody, send, sendFollowing, storeRequest, type Fetch } from "./http.js";
import { PROOF_HEADER, makeProof } from "./proof.js";
import type { AnswerRead, PaymentProtocol } from "./protocol.js";
import { TABLE } from "./shared.js";
import type { Addition, Asked, Option, Paid, Preference, Price, PurchaseRecord, Row, SignedPayment, Signer, Unfinished } from "./types.js";
import { x402 } from "./x402.js";

/** How long to wait for an outcome in all, and how often to send the same payment again, in seconds. */
export interface Wait {
  total: number;
  /** The wait before the second sending. Each later one is twice the one before. */
  first: number;
  /** The longest wait between two sendings. */
  most: number;
}
export const WAIT: Wait = { total: 300, first: 2, most: 30 };

export interface BuyerOptions extends Preference {
  /** The buyer's own signer. */
  signer: Signer;
  wait?: Partial<Wait>;
  /** Given each signed payment's record before it is sent. If it throws, nothing is sent. */
  save?: (record: PurchaseRecord) => void | Promise<void>;
  /** The largest agreement read, in bytes. 1 MB when absent. */
  largestAgreement?: number;
  /** Whether an agreement is fetched from a link that is not `https`. LCP requires `https`. */
  allowHttp?: boolean;
  /** How many seconds a signature can be used, given what the seller's offer lets. That, when absent. */
  usableSeconds?: (offered: number) => number;
  /** The present time in milliseconds. The machine's clock when absent. */
  clock?: () => number;
  fetch?: Fetch;
  /** Other words for `next`, by the row or the addition of the shared table they replace. */
  words?: Partial<Record<Row | Addition, string>>;
}

export interface AcceptOptions extends Preference {
  /** Another signer than the buyer's. */
  signer?: Signer;
  wait?: Partial<Wait>;
  /** Ends the wait. The purchase goes on at the seller, and can be continued. */
  signal?: AbortSignal;
}
export type ContinueOptions = Pick<AcceptOptions, "signer" | "wait" | "signal">;

export interface Buyer {
  /** Asks for something, as `fetch` does, and gives back the agreement and the price if there are any. Signs nothing. */
  ask(input: string | URL | Request, init?: RequestInit): Promise<Asked>;
  /**
   * Accepts one agreement, named by its H or given as its record: signs the payment, sends it, and follows the purchase
   * to an outcome. While a payment for that H is in hand it continues it, and signs nothing.
   */
  accept(purchase: string | PurchaseRecord, options?: AcceptOptions): Promise<Paid>;
  /** Sends the payment already signed again, and follows the purchase to an outcome. It never signs another payment. */
  continue(purchase: string | PurchaseRecord, options?: ContinueOptions): Promise<Paid>;
  /** The record of a purchase or an offer, as plain JSON. */
  record(h: string): PurchaseRecord | undefined;
  /** Drops an offer or a purchase from memory. */
  forget(h: string): void;
}

interface Purchase {
  record: PurchaseRecord;
  /** The row of the last answer to the payment, or undefined when there has been none. */
  last?: AnswerRead["row"];
  running?: Promise<Paid>;
}

const PROTOCOLS: Record<string, PaymentProtocol> = { [x402.name]: x402 };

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

/** The options a preference allows, most wanted first, then the one it chooses. */
function prefer(options: Option[], { networks, tokens, choose }: Preference): Option | undefined {
  const lower = tokens?.map((token) => token.toLowerCase());
  const rank = (list: string[] | undefined, value: string) => (list === undefined ? 0 : list.indexOf(value));
  const ranked = options
    .map((option) => ({ option, network: rank(networks, option.network), token: rank(lower, option.asset.toLowerCase()) }))
    .filter(({ network, token }) => network >= 0 && token >= 0)
    .sort((a, b) => a.network - b.network || a.token - b.token)
    .map(({ option }) => option);
  return choose === undefined ? ranked[0] : ranked.length === 0 ? undefined : choose(ranked);
}

const samePayer = (a: SignedPayment, b: SignedPayment) =>
  a.signer.toLowerCase() === b.signer.toLowerCase() && a.network === b.network && a.asset.toLowerCase() === b.asset.toLowerCase();

export function lcpBuyer(buyer: BuyerOptions): Buyer {
  const { fetch = globalThis.fetch, clock = Date.now, usableSeconds = (offered: number) => offered } = buyer;
  const purchases = new Map<string, Purchase>();
  const word = (row: Row) => buyer.words?.[row] ?? TABLE.outcomes[row].next;
  const addition = (name: Addition) => buyer.words?.[name] ?? TABLE.additions[name];
  const waiting = (own?: Partial<Wait>): Wait => ({ ...WAIT, ...buyer.wait, ...own });

  function unfinished(asked: PurchaseRecord["asked"]): Unfinished[] {
    const found: Unfinished[] = [];
    for (const { record, last, running } of purchases.values()) {
      if (record.payment === undefined) continue;
      if (record.asked.method !== asked.method || record.asked.url !== asked.url || record.asked.body !== asked.body) continue;
      const outcome = last === "stopped" ? "stopped" : running !== undefined || last === undefined || last === "still-working" || last === "proof-needed" ? "still-working" : undefined;
      if (outcome !== undefined) found.push({ h: record.h, outcome, until: record.payment.until });
    }
    return found;
  }

  function priceOf(protocol: PaymentProtocol, option: Option): Price {
    const { amount, asset, network } = option;
    const known = protocol.currency(option);
    return {
      amount,
      asset,
      network,
      ...(known === undefined ? {} : { currency: known.currency, text: `${formatUnits(BigInt(amount), known.decimals)} ${known.currency}` }),
    };
  }

  async function ask(input: string | URL | Request, init?: RequestInit): Promise<Asked> {
    const first = await storeRequest(input, init);
    const asked = { method: first.method, url: first.url, body: first.body };
    const { response, request } = await sendFollowing(fetch, first, init?.signal ?? undefined);
    const say = <R extends Row>(row: R) => {
      const { outcome, money } = TABLE.outcomes[row];
      return { outcome, money, next: word(row), unfinished: unfinished(asked) } as {
        outcome: (typeof TABLE.outcomes)[R]["outcome"];
        money: (typeof TABLE.outcomes)[R]["money"];
        next: string;
        unfinished: Unfinished[];
      };
    };

    const protocol = Object.values(PROTOCOLS).find((one) => one.asksForPayment(response));
    if (protocol === undefined) {
      if (response.ok) return { ...say("no-payment-needed"), response };
      const reason = (await reasonInBody(response.clone())) ?? `the seller answered ${response.status}`;
      return { ...say("declined"), reason, response };
    }
    const read = protocol.readOffer(response);
    if (read.is === "no-agreement") return { ...say("no-agreement"), response };
    await response.body?.cancel();
    if (read.is === "broken") return { ...say("agreement-unavailable"), reason: read.reason };
    if (read.is === "not-for-us") return { ...say("cannot-pay"), reason: read.reason };

    const { usable, unusable } = protocol.options(read.offer);
    const option = prefer(usable, buyer);
    if (option === undefined) {
      const left = usable.map(({ scheme, network, asset }) => `${scheme} on ${network} with ${asset}: not among the networks and tokens this agent uses`);
      return { ...say("cannot-pay"), reason: `the seller takes ${[...left, ...unusable].join("; ")}` };
    }

    const h = writeHashHex(read.h);
    const signals = [AbortSignal.timeout(waiting().total * 1000), ...(init?.signal ? [init.signal] : [])];
    const fetched = await fetchAgreement(read.legalContextUrl, read.h, {
      fetch,
      largest: buyer.largestAgreement ?? LARGEST_AGREEMENT,
      allowHttp: buyer.allowHttp ?? false,
      signal: AbortSignal.any(signals),
    });
    if (fetched.is === "unavailable") return { ...say("agreement-unavailable"), reason: fetched.reason };
    if (fetched.is === "mismatch") return { ...say("hash-mismatch"), h, found: fetched.found };

    const { agreement } = fetched;
    const record: PurchaseRecord = {
      version: 1,
      protocol: protocol.name,
      h,
      asked,
      request,
      agreement: { url: agreement.url, bytes: encodeBase64(agreement.bytes) },
      offer: read.offer,
      option,
    };
    purchases.set(h, { record });
    return {
      ...say("offered"),
      offer: "open",
      h,
      agreement,
      price: priceOf(protocol, option),
      payTo: option.payTo,
      answeredBy: request.url,
      record: structuredClone(record),
    };
  }

  function find(purchase: string | PurchaseRecord): Purchase {
    const h = typeof purchase === "string" ? purchase.toLowerCase() : purchase.h;
    const held = purchases.get(h);
    if (held !== undefined && (typeof purchase === "string" || held.record.payment !== undefined || purchase.payment === undefined)) return held;
    if (typeof purchase === "string") throw new Error(`there is no offer or purchase with the H ${h} here: ask first, or give its record`);
    if (purchase.version !== 1 || PROTOCOLS[purchase.protocol] === undefined) throw new Error("this is not a purchase record this version of the package can read");
    const restored: Purchase = { record: structuredClone(purchase) };
    purchases.set(h, restored);
    return restored;
  }

  const protocolOf = (purchase: Purchase) => PROTOCOLS[purchase.record.protocol]!;

  /** One run for a purchase at a time: a second call while one is running is given the same outcome. */
  function once(purchase: Purchase, run: () => Promise<Paid>): Promise<Paid> {
    purchase.running ??= run().finally(() => delete purchase.running);
    return purchase.running;
  }

  async function sign(purchase: Purchase, own: AcceptOptions): Promise<string | undefined> {
    const { record } = purchase;
    const protocol = protocolOf(purchase);
    const signer = own.signer ?? buyer.signer;
    const { usable } = protocol.options(record.offer);
    const chosen = own.networks ?? own.tokens ?? own.choose;
    // The same way to pay as before, against the seller's latest offer, unless this call names another.
    const option =
      chosen === undefined
        ? usable.find((one) => one.network === record.option.network && one.asset.toLowerCase() === record.option.asset.toLowerCase())
        : prefer(usable, own);
    if (option === undefined) throw new Error("the seller's offer has no way to pay that this call allows, so nothing was signed");
    const until = new Date((Math.floor(clock() / 1000) + usableSeconds(protocol.usableSeconds(record.offer, option))) * 1000);
    const payment = await protocol.sign(signer, record.offer, option, readHashHex(record.h), until);
    const earlier = record.payment;
    const signed: PurchaseRecord = { ...record, option, payment };
    await buyer.save?.(structuredClone(signed));
    purchase.record = signed;
    delete purchase.last;
    const changed = earlier !== undefined && !samePayer(earlier, payment) && Date.parse(earlier.until) > clock();
    return changed ? addition("payer-changed") : undefined;
  }

  function paid(purchase: Purchase, read: AnswerRead, response: Response | undefined, warning: string | undefined): Paid {
    const { record } = purchase;
    const { h } = record;
    // A purchase that settled stays settled: a later answer about a proof, or a lost connection, does not reopen it.
    if (purchase.last !== "settled") purchase.last = read.row;
    if (read.offer !== undefined) purchase.record = { ...record, offer: read.offer };
    const { money } = TABLE.outcomes[read.row];
    const say = (text: string) => ({
      h,
      money,
      until: record.payment!.until,
      next: warning === undefined ? text : `${text} ${warning}`,
      ...(read.reason === undefined ? {} : { reason: read.reason }),
    });
    switch (read.row) {
      case "settled": {
        const goods = read.goods ?? "here";
        return {
          outcome: "bought",
          ...say(goods === "gone" ? addition("goods-gone") : goods === "not-ready" ? addition("goods-not-ready") : word("settled")),
          goods,
          response: response!,
          agreement: agreementOf(record.agreement.url, decodeBase64(record.agreement.bytes)),
          ...(read.transaction === undefined ? {} : { transaction: read.transaction }),
          ...(read.network === undefined ? {} : { network: read.network }),
        };
      }
      case "not-taken":
        return { outcome: "payment-not-accepted", offer: "open", ...say(word("not-taken")) };
      case "ended":
        return { outcome: "payment-not-accepted", offer: "ended", ...say(word("ended")) };
      case "seller-refused":
        return { outcome: "seller-declined", offer: "open", ...say(word("seller-refused")), response: response! };
      case "stopped":
        return { outcome: "stopped", ...say(word("stopped")) };
      case "still-working":
      case "proof-needed":
        return { outcome: "still-working", ...say(word(read.row)) };
    }
  }

  /**
   * Sends the payment, and the same payment again while it is in hand, until there is an outcome or the wait is over.
   * Once a payment has been sent nothing here throws: whatever goes wrong is told as a purchase that is not finished.
   */
  async function follow(purchase: Purchase, own: ContinueOptions, first: boolean, warning?: string): Promise<Paid> {
    const { record } = purchase;
    const payment = record.payment!;
    const protocol = protocolOf(purchase);
    const wait = waiting(own.wait);
    const over = AbortSignal.any([AbortSignal.timeout(wait.total * 1000), ...(own.signal === undefined ? [] : [own.signal])]);
    const known = own.signer ?? buyer.signer;
    const presented = protocol.present(payment);
    let sellersClock = 0;
    let refusedProofs = 0;
    let pause = wait.first;
    let last: { read: AnswerRead; response?: Response } = { read: { row: "still-working", reason: "there was no answer from the seller in the time this agent waits" } };

    for (let sent = 0; ; sent++) {
      const alone = first && sent === 0;
      let proof: Record<string, string> = {};
      if (!alone) {
        try {
          proof = { [PROOF_HEADER]: await makeProof(known, record.h, new Date(clock() + sellersClock)) };
        } catch (error) {
          // The signer is not asked again and again: the purchase can be continued once it signs.
          last = { read: { row: "still-working", reason: `the signer made no proof that it holds the key that paid: ${messageOf(error)}` } };
          break;
        }
      }
      // The wait ends a request that has no answer yet, and never the body of an answer that is given back.
      const request = new AbortController();
      const end = () => request.abort(over.reason);
      over.addEventListener("abort", end);
      try {
        if (over.aborted) break;
        const response = await send(fetch, record.request, { ...presented, ...proof }, request.signal);
        const read = await protocol.readAnswer(response, record.h, alone);
        last = { read, response };
        if (read.row === "proof-needed") {
          // Once more, by the seller's own clock where its answer gives it.
          const date = Date.parse(response.headers.get("date") ?? "");
          if (!Number.isNaN(date)) sellersClock = date - clock();
          refusedProofs++;
          if (refusedProofs < 2) continue;
          break;
        }
        if (read.row !== "still-working" && !(read.row === "settled" && read.goods === "not-ready")) break;
      } catch (error) {
        if (last.read.row === "still-working" && !over.aborted) last = { read: { row: "still-working", reason: messageOf(error) } };
      } finally {
        over.removeEventListener("abort", end);
      }
      await sleep(pause, over);
      if (over.aborted) break;
      pause = Math.min(pause * 2, wait.most);
    }
    return paid(purchase, last.read, last.response, warning);
  }

  async function accept(which: string | PurchaseRecord, options: AcceptOptions = {}): Promise<Paid> {
    const purchase = find(which);
    return once(purchase, async () => {
      const open = purchase.record.payment === undefined || purchase.last === "not-taken" || purchase.last === "seller-refused";
      if (!open) return follow(purchase, options, false);
      const warning = await sign(purchase, options);
      return follow(purchase, options, true, warning);
    });
  }

  async function continueIt(which: string | PurchaseRecord, options: ContinueOptions = {}): Promise<Paid> {
    const purchase = find(which);
    if (purchase.record.payment === undefined) throw new Error(`nothing has been signed for the H ${purchase.record.h}, so there is nothing to continue: accept it first`);
    return once(purchase, () => follow(purchase, options, false));
  }

  return {
    ask,
    accept,
    continue: continueIt,
    record: (h) => structuredClone(purchases.get(h.toLowerCase())?.record),
    forget: (h) => void purchases.delete(h.toLowerCase()),
  };
}
