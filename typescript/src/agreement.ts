// The agreement itself: fetched from the seller's link, and held to H before anybody reads it.
import { hashAtr, hashesEqual, writeHashHex } from "@integraledger/lcp-core";
import { readAtMost, type Fetch } from "./http.js";
import type { Agreement } from "./types.js";
import { messageOf } from "./values.js";

export interface FetchAgreementOptions {
  fetch?: Fetch;
  /** The largest agreement read, in bytes. */
  largest?: number;
  /** Whether a link that is not `https` is fetched. LCP requires `https`. */
  allowHttp?: boolean;
  signal?: AbortSignal;
}

export type FetchedAgreement =
  | { is: "agreement"; agreement: Agreement }
  | { is: "mismatch"; found: string; reason: string }
  | { is: "unavailable"; reason: string };

/** The largest agreement read when the developer sets no other: 1 MB. */
export const LARGEST_AGREEMENT = 1_000_000;

/** The agreement as kept, with its text where the bytes are valid UTF-8, so that what is read is what is signed. */
export function agreementOf(url: string, bytes: Uint8Array): Agreement {
  try {
    return { url, bytes, text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { url, bytes };
  }
}

/** Fetches the agreement at the seller's link and compares its SHA-256 with H. */
export async function fetchAgreement(
  url: string,
  h: Uint8Array,
  options: FetchAgreementOptions = {},
): Promise<FetchedAgreement> {
  const { fetch = globalThis.fetch, largest = LARGEST_AGREEMENT, allowHttp = false, signal } = options;
  const allowed = (address: string) => {
    const { protocol } = new URL(address);
    return protocol === "https:" || (allowHttp && protocol === "http:");
  };
  let bytes: Uint8Array | undefined;
  try {
    if (!allowed(url))
      return {
        is: "unavailable",
        reason: `the agreement's link is not an https link: ${url}. For a test on your own machine, set \`allowHttp\``,
      };
    const response = await fetch(url, signal === undefined ? {} : { signal });
    if (response.url !== "" && !allowed(response.url)) {
      await response.body?.cancel();
      return {
        is: "unavailable",
        reason: `the agreement's link leads to one that is not an https link: ${response.url}`,
      };
    }
    if (!response.ok) {
      await response.body?.cancel();
      return { is: "unavailable", reason: `the agreement's link answered ${response.status}: ${url}` };
    }
    bytes = await readAtMost(response, largest);
  } catch (error) {
    return { is: "unavailable", reason: `the agreement could not be fetched from ${url}: ${messageOf(error)}` };
  }
  if (bytes === undefined)
    return { is: "unavailable", reason: `the agreement at ${url} is larger than ${largest} bytes, the largest read` };
  const found = hashAtr(bytes);
  if (!hashesEqual(found, h)) {
    const its = writeHashHex(found);
    return { is: "mismatch", found: its, reason: `${url} gave ${bytes.length} bytes, whose hash is ${its}` };
  }
  return { is: "agreement", agreement: agreementOf(url, bytes) };
}
