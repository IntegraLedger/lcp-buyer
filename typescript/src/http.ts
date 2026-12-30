// Requests and answers over HTTP: how one is kept and sent again, redirects, and what an answer says by its headers and
// its body.
import { decodeBase64, encodeBase64 } from "@integraledger/lcp-core";
import { failed } from "./errors.js";
import type { Json, StoredRequest } from "./types.js";
import { isObject, textIn } from "./values.js";

export type Fetch = typeof globalThis.fetch;

const MOST_REDIRECTS = 20;
const ONLY_FOR_ONE_HOST = new Set(["authorization", "cookie", "proxy-authorization"]);

/** A request in the form that is kept and sent again. Its body is read whole. */
export async function storeRequest(input: string | URL | Request, init?: RequestInit): Promise<StoredRequest> {
  const request = new Request(input, init);
  // Not every browser says whether there is a body: where there can be none, none is asked for.
  const hasNone = request.body === null || request.method === "GET" || request.method === "HEAD";
  const body = hasNone ? null : encodeBase64(new Uint8Array(await request.arrayBuffer()));
  return { method: request.method, url: request.url, headers: [...request.headers], body };
}

export function send(
  fetch: Fetch,
  request: StoredRequest,
  added: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  const headers = new Headers(request.headers);
  for (const [name, value] of Object.entries(added)) headers.set(name, value);
  return fetch(request.url, {
    method: request.method,
    headers,
    redirect: "manual",
    ...(request.body === null ? {} : { body: Uint8Array.from(decodeBase64(request.body)) }),
    ...(signal === undefined ? {} : { signal }),
  });
}

/** Where a redirect leads, as the seller wrote it, or null when the answer is none. */
export const redirectIn = ({ status, headers }: Response): string | null =>
  [301, 302, 303, 307, 308].includes(status) ? headers.get("location") : null;

/** What an answer that sells nothing says by itself. */
export function unsold(response: Response): string {
  if (response.type === "opaqueredirect") return "the seller redirects, and a web page is not told where to";
  const to = redirectIn(response);
  if (to === null) return `the seller answered ${response.status}`;
  return `the seller redirects to ${to}, and a redirect from https to http is not followed`;
}

/**
 * Sends a request with no payment, and follows redirects as a browser does, but none from https to http. It gives
 * back the answer and the request as it reached the address that answered, because the payment goes to that address
 * with that request.
 */
export async function sendFollowing(
  fetch: Fetch,
  first: StoredRequest,
  signal?: AbortSignal,
): Promise<{ response: Response; request: StoredRequest }> {
  let request = first;
  for (let followed = 0; ; followed++) {
    const response = await send(fetch, request, {}, signal);
    const location = redirectIn(response);
    if (location === null) return { response, request };
    const to = new URL(location, request.url);
    if (to.protocol === "http:" && request.url.startsWith("https:")) return { response, request };
    if (followed === MOST_REDIRECTS)
      throw failed("too-many-redirects", `${first.url} redirected more than ${MOST_REDIRECTS} times`);
    await response.body?.cancel();
    const toGet =
      (response.status === 303 && request.method !== "HEAD") ||
      ((response.status === 301 || response.status === 302) && request.method === "POST");
    const otherHost = to.origin !== new URL(request.url).origin;
    request = {
      method: toGet ? "GET" : request.method,
      url: to.href,
      headers: request.headers.filter(
        ([name]) =>
          !(otherHost && ONLY_FOR_ONE_HOST.has(name.toLowerCase())) &&
          !(toGet && name.toLowerCase().startsWith("content-")),
      ),
      body: toGet ? null : request.body,
    };
  }
}

/**
 * A body's bytes, or undefined as soon as there are more than `most`. The signal ends the reading, and the
 * connection.
 */
export async function readAtMost(
  response: Response,
  most: number,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  if (response.body === null) return new Uint8Array();
  // Through a stream of its own, always: to leave off reading one half of a cloned answer waits for the other half.
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>(),
    signal === undefined ? {} : { signal },
  );
  const parts: Uint8Array[] = [];
  let length = 0;
  // By a reader, and not by `for await`, which not every browser that is in use has for a stream.
  const reader = body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > most) {
      void reader.cancel();
      return undefined;
    }
    parts.push(value);
  }
  const read = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    read.set(part, at);
    at += part.length;
  }
  return read;
}

/**
 * The JSON object that a text is, or undefined when it is none. It is read by the language's own reader, and not by
 * lcp-core's: that one's rule is for what is hashed or signed, and what a seller says is neither. A receipt with an
 * odd number somewhere in it is a receipt all the same.
 */
function objectIn(text: string): Json | undefined {
  try {
    const read: unknown = JSON.parse(text);
    return isObject(read) ? read : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The JSON object in a header's value, or undefined when there is none. It is read loosely, in either alphabet of
 * base64, up to its padding and past what is no letter of it: an agreement that is named in a broken way is not taken
 * for none.
 */
export function jsonIn(value: string | null): Json | undefined {
  if (value === null) return undefined;
  const letters = (value.split("=", 1)[0] ?? "").replace(/[^A-Za-z0-9+/_-]/g, "");
  const whole = letters.length % 4 === 1 ? letters.slice(0, -1) : letters;
  const read = atob(whole.replaceAll("-", "+").replaceAll("_", "/"));
  return objectIn(new TextDecoder("utf-8", { ignoreBOM: true }).decode(Uint8Array.from(read, (c) => c.charCodeAt(0))));
}

const LARGEST_WORDS = 65_536;

/** The JSON object in an answer's body, or an empty one. It reads the body. */
export async function jsonInBody(response: Response, signal?: AbortSignal): Promise<Json> {
  const body = await readAtMost(response, LARGEST_WORDS, signal);
  return (body === undefined ? undefined : objectIn(new TextDecoder().decode(body))) ?? {};
}

/** Why a seller answered as it did, in its own words: MPP's `detail`, or else a `reason` or an `error`. */
export const reasonIn = (body: Json): string | undefined =>
  textIn(body["detail"]) ?? textIn(body["reason"]) ?? textIn(body["error"]);

/** When the seller answered, in milliseconds: by its own clock where it says so, and else `now`. */
export function answeredAt(response: Response, now: number): number {
  const date = Date.parse(response.headers.get("date") ?? "");
  return Number.isNaN(date) ? now : date;
}
