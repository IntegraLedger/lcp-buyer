import { decodeBase64, encodeBase64 } from "@integraledger/lcp-core";
import type { Json, StoredRequest } from "./types.js";

export type Fetch = typeof globalThis.fetch;

const MOST_REDIRECTS = 20;
const ONLY_FOR_ONE_HOST = new Set(["authorization", "cookie", "proxy-authorization"]);

/** A request in the form that is kept and sent again. Its body is read whole. */
export async function storeRequest(input: string | URL | Request, init?: RequestInit): Promise<StoredRequest> {
  const request = new Request(input, init);
  const body = request.body === null ? null : encodeBase64(new Uint8Array(await request.arrayBuffer()));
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

/**
 * Sends a request with no payment, and follows redirects as a browser does. It gives back the answer and the request
 * as it reached the address that answered, because the payment goes to that address with that request.
 */
export async function sendFollowing(
  fetch: Fetch,
  first: StoredRequest,
  signal?: AbortSignal,
): Promise<{ response: Response; request: StoredRequest }> {
  let request = first;
  for (let followed = 0; ; followed++) {
    const response = await send(fetch, request, {}, signal);
    const location = response.headers.get("location");
    if (![301, 302, 303, 307, 308].includes(response.status) || location === null) return { response, request };
    if (followed === MOST_REDIRECTS) throw new Error(`${first.url} redirected more than ${MOST_REDIRECTS} times`);
    await response.body?.cancel();
    const to = new URL(location, request.url);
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

/** A body's bytes, or undefined as soon as there are more than `most`. The signal ends the reading, and the connection. */
export async function readAtMost(
  response: Response,
  most: number,
  signal?: AbortSignal,
): Promise<Uint8Array | undefined> {
  if (response.body === null) return new Uint8Array();
  // Through a stream of its own, always: to leave off reading one half of a cloned answer waits for the other half.
  const body = response.body.pipeThrough(new TransformStream(), signal === undefined ? {} : { signal });
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const part of body as unknown as AsyncIterable<Uint8Array>) {
    length += part.length;
    if (length > most) return undefined;
    parts.push(part);
  }
  return new Uint8Array(Buffer.concat(parts));
}

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** What has to be there. Where it is not, the fault is this package's own, or that of a record that something else wrote. */
export function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`there is no ${what}`);
  return value;
}

/** Only the values that are there. */
export const given = <T extends object>(values: T): { [K in keyof T]?: NonNullable<T[K]> } =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as never;

/** A value that is a string with something in it. */
export const textIn = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

function objectIn(text: string): Json | undefined {
  try {
    const read: unknown = JSON.parse(text);
    return isObject(read) ? read : undefined;
  } catch {
    return undefined;
  }
}

/** The JSON object in a header's value, or undefined when there is none. */
export const jsonIn = (value: string | null, encoding: "base64" | "base64url"): Json | undefined =>
  value === null ? undefined : objectIn(Buffer.from(value, encoding).toString("utf8"));

const LARGEST_WORDS = 65_536;

/** The JSON object in an answer's body, or an empty one. It reads the body. */
export async function jsonInBody(response: Response, signal?: AbortSignal): Promise<Json> {
  const body = await readAtMost(response, LARGEST_WORDS, signal);
  return (body === undefined ? undefined : objectIn(new TextDecoder().decode(body))) ?? {};
}

/** Why a seller answered as it did, in its own words: MPP's `detail`, or else a `reason` or an `error`. */
export const reasonIn = (body: Json): string | undefined =>
  textIn(body["detail"]) ?? textIn(body["reason"]) ?? textIn(body["error"]);

/** What an error says, with what caused it: fetch puts the useful part in `cause`. */
export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}: ${messageOf(error.cause)}`;
}

/** When the seller answered, in milliseconds: by its own clock where it says so, and else `now`. */
export function answeredAt(response: Response, now: number): number {
  const date = Date.parse(response.headers.get("date") ?? "");
  return Number.isNaN(date) ? now : date;
}
