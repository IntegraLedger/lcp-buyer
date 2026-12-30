// One end for a whole call: how long it may take in all, and the caller's own signal. Everything that is waited for
// is held against it: the seller, the signer, the card's client and `save`.
import { failed } from "./errors.js";

/** How long to wait for an outcome in all, and how often to send the same payment again, in seconds. */
export interface Wait {
  total: number;
  /** The wait before the second sending. Each later one is twice the one before. */
  first: number;
  /** The longest wait between two sendings. */
  most: number;
}
export const WAIT: Wait = { total: 300, first: 2, most: 30 };

/** The longest a timer can run. */
const LONGEST = 2 ** 31 - 1;

export class End {
  readonly #at: number;
  readonly #signal: AbortSignal | undefined;
  #over = false;

  constructor(seconds: number, signal?: AbortSignal | null) {
    this.#at = performance.now() + seconds * 1000;
    this.#signal = signal ?? undefined;
  }

  get reached(): boolean {
    return this.#over || this.#signal?.aborted === true || performance.now() >= this.#at;
  }

  #why(): unknown {
    return this.#signal?.aborted ? this.#signal.reason : failed("time-over", "the time this agent waits is over");
  }

  /**
   * Begins something unless the end is reached, and waits for it no longer than that. The signal it is given ends
   * with the wait, and not later: what was given back, such as an answer whose body is still to be read, goes on.
   */
  async within<T>(begin: (signal: AbortSignal) => T | Promise<T>): Promise<T> {
    if (this.reached) throw this.#why();
    const own = new AbortController();
    let stop = () => {};
    const ended = new Promise<never>((_, reject) => {
      stop = () => {
        this.#over = true;
        reject(this.#why());
        own.abort();
      };
    });
    const timer = setTimeout(stop, Math.min(this.#at - performance.now(), LONGEST));
    this.#signal?.addEventListener("abort", stop);
    try {
      return await Promise.race([begin(own.signal), ended]);
    } finally {
      clearTimeout(timer);
      this.#signal?.removeEventListener("abort", stop);
    }
  }

  /** Waits so many seconds, or until the end. */
  async sleep(seconds: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slept = () => new Promise<void>((resolve) => void (timer = setTimeout(resolve, seconds * 1000)));
    await this.within(slept).catch(() => {});
    clearTimeout(timer);
  }
}
