// Keeps purchase records as files in a folder: one way to give `save`, for an agent that has a disk.
import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PurchaseRecord } from "./types.js";

/** A `save` that writes each record to `<folder>/<H>.json`, readable by its owner alone, whole or not at all. */
export function saveTo(folder: string): (record: PurchaseRecord) => Promise<void> {
  return async (record) => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const writing = join(folder, `${record.h}.${randomUUID()}.writing`);
    await writeFile(writing, JSON.stringify(record), { mode: 0o600, flush: true });
    await rename(writing, join(folder, `${record.h}.json`));
  };
}

/** Every record in the folder, and the names of the files that hold none. A folder that is not there yet holds nothing. */
export async function readFrom(folder: string): Promise<{ records: PurchaseRecord[]; unreadable: string[] }> {
  const names = await readdir(folder).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  const records: PurchaseRecord[] = [];
  const unreadable: string[] = [];
  for (const name of names.filter((one) => one.endsWith(".json"))) {
    try {
      records.push(JSON.parse(await readFile(join(folder, name), "utf8")) as PurchaseRecord);
    } catch {
      unreadable.push(name);
    }
  }
  return { records, unreadable };
}
