// What a price is, whoever asks for it and wherever it is paid.
import { canonicalJsonDigest, writeHashHex } from "@integraledger/lcp-core";
import { formatUnits } from "viem";
import { TOKENS } from "./shared.js";
import type { Price } from "./types.js";

/** The hash that names a price: of the seller's request, but for what changes each time it is asked. */
export const nameOf = (request: object): string => writeHashHex(canonicalJsonDigest(request));

/** Whether an amount is a whole number in its one form: `0500` is none. */
export const isWhole = (amount: string): boolean => /^(0|[1-9][0-9]*)$/.test(amount);

/** The amount in words, for a token that x402 itself lists on that network. */
export function textOf(network: string | undefined, token: string, amount: string): { text?: string } {
  const known = TOKENS[`${network} ${token.toLowerCase()}`];
  return known === undefined || !isWhole(amount)
    ? {}
    : { text: `${formatUnits(BigInt(amount), known.decimals)} ${known.symbol}` };
}

/** An amount as a sentence has it. */
export const amountOf = ({ text, amount, currency }: Price): string => text ?? `${amount} of ${currency}`;

/** Why nothing can be signed for so long, on any ledger. The last is a date no clock can write. */
export const whyNotFor = ({ seconds = 0 }: Price): string | undefined =>
  Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 1e12
    ? undefined
    : `no signature can be made for ${seconds} seconds`;
