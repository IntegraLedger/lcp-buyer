// Small questions about a value, whatever it came from.
import { failed } from "./errors.js";
import type { Json } from "./types.js";

export const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * What has to be there. Where it is not, the fault is this package's own, or that of a record that something else
 * wrote.
 */
export function must<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw failed("wrong-type", `there is no ${what}`);
  return value;
}

/** Only the values that are there. */
export const given = <T extends object>(values: T): { [K in keyof T]?: NonNullable<T[K]> } =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined)) as never;

/** A value that is a string with something in it. */
export const textIn = (value: unknown): string | undefined =>
  typeof value === "string" && value !== "" ? value : undefined;

/** What an error says, with what caused it: fetch puts the useful part in `cause`. */
export function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause === undefined ? error.message : `${error.message}: ${messageOf(error.cause)}`;
}
