// Keeps purchase records as files in a folder: one way to give `save`, for an agent that has a disk.
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PurchaseRecord } from "./types.js";

/** A `save` that writes each record to `<folder>/<H>.json`, readable by its owner alone, whole or not at all. */
export function saveTo(folder: string): (record: PurchaseRecord) => Promise<void> {
  return async (record) => {
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const path = join(folder, `${record.h}.json`);
    await writeFile(`${path}.writing`, JSON.stringify(record), { mode: 0o600, flush: true });
    await rename(`${path}.writing`, path);
  };
}

/** Every record in the folder, for `continue`. */
export async function readFrom(folder: string): Promise<PurchaseRecord[]> {
  const names = (await readdir(folder)).filter((name) => name.endsWith(".json"));
  return Promise.all(
    names.map(async (name) => JSON.parse(await readFile(join(folder, name), "utf8")) as PurchaseRecord),
  );
}
