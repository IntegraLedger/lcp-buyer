// The words that this package's errors carry.

/**
 * Why this package threw, as the `code` of its error. Five are its own: `no-purchase`, there is none here with that
 * H, or nothing is signed for it; `no-setting`, this buyer has no account for the ledger; `would-forget`, something
 * signed would be forgotten: a store holds what the record does not know or what cannot be read, or `forget` was
 * asked to drop a payment that is being made or can still be taken; `time-over`, the call's time is over; and
 * `too-many-redirects`. The others mean what they mean in `@integraledger/lcp-core` and `@integraledger/lcp`, whose
 * own errors carry a word too.
 */
export type ErrorWord =
  | "no-purchase"
  | "no-setting"
  | "would-forget"
  | "time-over"
  | "too-many-redirects"
  | "disagree"
  | "wrong-signer"
  | "wrong-version"
  | "wrong-type"
  | "bad-form";

export const failed = (code: ErrorWord, message: string, options?: ErrorOptions): Error & { code: ErrorWord } =>
  Object.assign(new Error(message, options), { code });
