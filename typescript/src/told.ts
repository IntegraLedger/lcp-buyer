// What `accept` and `continue` give: a record as an answer, with what the seller has just said of it.
import { decodeBase64 } from "@integraledger/lcp-core";
import { agreementOf } from "./agreement.js";
import { isUnderAgreement } from "./record.js";
import type { Known } from "./sending.js";
import { madeFor, standing, type StandingOptions } from "./standing.js";
import type { Accepted, Agreement, Landed, PurchaseRecord, Sent } from "./types.js";
import { given, must } from "./values.js";

export const agreementIn = ({ agreement }: PurchaseRecord): Agreement =>
  agreementOf(agreement.url, decodeBase64(agreement.bytes));

/** Where something that was sent stands on a public ledger, as the seller names it. */
const landed = ({ reference, network, price }: Sent): Landed | undefined => {
  const on = network ?? price.network;
  return reference === undefined || on === undefined ? undefined : { transaction: reference, network: on };
};

/** What an answer says, or what the record says where there is none. */
export function told(
  record: PurchaseRecord,
  { answer, response, reason, unsaved }: Known,
  options: Omit<StandingOptions, "goods">,
): Accepted {
  const goods = answer?.goods ?? "not-given";
  const { outcome, offer, money, until, untilIsEstimated, next } = standing(record, { ...options, goods });
  const agreement = record.sent.findLast(({ does, reference }) => does === "agrees" && reference !== undefined);
  const agreedIn = agreement === undefined || !isUnderAgreement(record) ? undefined : landed(agreement);
  const made = madeFor(record);
  const agreedFor = made && { amount: made.amount, currency: made.currency, ...given({ text: made.text }) };
  const all = {
    h: record.h,
    money,
    next,
    agreement: agreementIn(record),
    ...given({ until, untilIsEstimated, agreedIn, agreedFor, reason: reason ?? record.said?.reason, unsaved }),
  };
  const prices = structuredClone(record.prices);
  switch (outcome) {
    case "agreement-offered":
    case "agreed":
      return { ...all, outcome, offer: "open", prices };
    case "payment-not-accepted":
      return { ...all, outcome, offer: must(offer, "word on the offer"), prices };
    case "seller-declined":
      return { ...all, outcome, offer: "open", prices, ...given({ response }) };
    case "bought": {
      const paid = must(
        record.sent.find(({ word }) => word === "settled"),
        "payment that settled the sale",
      );
      const paidIn = paid.does === "pays" ? landed(paid) : undefined;
      const reference = paidIn ? undefined : paid.reference;
      // An answer that brings no goods was read for its words, and cannot be read again.
      const unread = response?.bodyUsed ? undefined : response;
      return { ...all, outcome, goods, ...given({ paidIn, reference, response: unread }) };
    }
    case "still-working":
    case "stopped":
      return { ...all, outcome };
  }
}
