// Keeps purchase records as files in a folder: one way to give `save`, for an agent that has a disk.
import { randomUUID } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { failed } from "./errors.js";
import { recordIn } from "./reading.js";
import { knows } from "./record.js";
import type { PurchaseRecord } from "./types.js";

const isNotThere = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "ENOENT";
const isThere = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === "EEXIST";

/** What a file holds, or undefined when there is none. */
async function recordAt(path: string): Promise<PurchaseRecord | undefined> {
  const text = await readFile(path, "utf8").catch((error: unknown) => {
    if (isNotThere(error)) return undefined;
    throw error;
  });
  return text === undefined ? undefined : recordIn(JSON.parse(text));
}

async function write(folder: string, record: PurchaseRecord): Promise<void> {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const path = join(folder, `${record.h}.json`);
  const offer = join(folder, `${record.h}.offer.json`);
  const kept = await recordAt(path).catch((error: unknown) => {
    throw failed("would-forget", `${path} cannot be read, and is not written over`, { cause: error });
  });
  if (kept !== undefined && !knows(record, kept)) {
    throw failed(
      "would-forget",
      `${path} holds something signed for this purchase that this record does not know: go on from that one`,
    );
  }
  const writing = join(folder, `${record.h}.${randomUUID()}.writing`);
  await writeFile(writing, JSON.stringify(record), { mode: 0o600, flush: true });
  if (record.sent.length === 0 || kept !== undefined) {
    await rename(writing, record.sent.length === 0 ? offer : path);
    return;
  }
  // Several processes can be here at the same time with an act of their own. The one that makes the file is the first.
  try {
    await link(writing, path);
  } catch (error) {
    if (!isThere(error)) throw error;
    await write(folder, record);
    return;
  } finally {
    await unlink(writing);
  }
  await unlink(offer).catch(() => {});
}

/**
 * A `save` that writes each record to `<folder>/<H>.json`, or to `<H>.offer.json` while nothing is signed for it,
 * readable by its owner alone, whole or not at all. It refuses to write over a record that holds something signed
 * which the new one does not know: another process has gone on with that purchase. Of several that sign for one H at
 * the same time, one alone is saved.
 */
export function saveTo(folder: string): (record: PurchaseRecord) => Promise<void> {
  // One at a time, so that each sees what the one before has written.
  let last: Promise<void> = Promise.resolve();
  return (record) => (last = last.catch(() => {}).then(() => write(folder, record)));
}

/**
 * Every record in the folder, and the names of the files that hold none this version can read. No folder yet holds
 * nothing.
 */
export async function readFrom(folder: string): Promise<{ records: PurchaseRecord[]; unreadable: string[] }> {
  const names = await readdir(folder).catch((error: unknown) => {
    if (isNotThere(error)) return [];
    throw error;
  });
  const records: PurchaseRecord[] = [];
  const unreadable: string[] = [];
  for (const name of names.filter((one) => one.endsWith(".json"))) {
    try {
      const record = await recordAt(join(folder, name));
      if (record !== undefined) records.push(record);
    } catch {
      unreadable.push(name);
    }
  }
  // What was signed stands in the place of its offer, which a program that ended in between left behind.
  const signed = new Set(records.filter(({ sent }) => sent.length > 0).map(({ h }) => h));
  return { records: records.filter(({ h, sent }) => sent.length > 0 || !signed.has(h)), unreadable };
}
