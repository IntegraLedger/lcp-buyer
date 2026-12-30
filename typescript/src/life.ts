// How long an act lives: what was shown bounds it, on every ledger.
import { failed } from "./errors.js";
import type { Life, MadeAct } from "./ledger.js";

/** When something that is made now for so long ends, to the second. */
export const endOf = ({ now, seconds }: Pick<Life, "now" | "seconds">): Date =>
  new Date((Math.floor(now / 1000) + seconds) * 1000);

/** The end of an act, as a record has it. One that says its end by a clock never lives for longer than was shown. */
export function endIn({ until, untilIsEstimated }: MadeAct, life: Life) {
  if (untilIsEstimated !== true && until > endOf(life))
    throw failed("disagree", `the ledger's part signed for longer than was shown, until ${until.toISOString()}`);
  return { until: until.toISOString(), ...(untilIsEstimated === true ? { untilIsEstimated } : {}) };
}

/**
 * For a ledger that goes by its own count and no clock: how many of its ledgers or rounds so many seconds are, by
 * what one takes as a habit. Stellar and the XRP Ledger take five seconds.
 */
export const ledgersIn = (seconds: number, each = 5): number => Math.max(1, Math.floor(seconds / each));

/** The end of an act on such a ledger, told about. It is twice as far as was aimed at, for a habit is no promise. */
export const roughEnd = ({ now, seconds }: Pick<Life, "now" | "seconds">) => ({
  until: new Date(now + 2000 * seconds),
  untilIsEstimated: true,
});
