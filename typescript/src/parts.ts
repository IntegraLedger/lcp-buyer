// What the ledgers' parts say and do alike.
import { failed } from "./errors.js";
import { isWhole } from "./prices.js";
import { isObject } from "./values.js";

export const PAYS_ITSELF = "it pays this buyer's own account";
export const PAYS_ITS_FEE = "its fee is to be paid by this buyer's own account";

/** Why an amount is none on a ledger that counts in whole units, or undefined when it is one. */
export const whyNotWhole = (amount: string): string | undefined =>
  isWhole(amount) ? undefined : `the amount is not a whole number: ${amount}`;

/** The same, on a ledger that cannot move 0. */
export const whyNoAmount = (amount: string): string | undefined =>
  amount === "0" ? "this ledger cannot move nothing" : whyNotWhole(amount);

/**
 * Whether a request by x402 says that whoever pays bears the ledger's fee too. A ledger where nobody else can takes no
 * other request, so that the buyer is told of it.
 */
export const isFeeOwn = ({ extra }: { extra?: unknown }): boolean =>
  isObject(extra) && extra["areFeesSponsored"] === false;
export const FEE_NOT_SAID = "it does not say that the buyer pays the ledger's fee";

/** A signed act is read back, and is the one that was asked for, or an error. */
export function holdTo(isAsAsked: boolean): void {
  if (!isAsAsked) throw failed("disagree", "the signed act is not the one that was to be signed");
}
