// Writes src/shared.ts from shared/outcomes.json and shared/rules.md, the one table and the one text that every
// language's package is made from. It empties dist/ too, so that a build holds nothing of the one before.
import { readFileSync, rmSync, writeFileSync } from "node:fs";

const here = (path) => new URL(path, import.meta.url);
const table = JSON.parse(readFileSync(here("../shared/outcomes.json"), "utf8"));
const rules = readFileSync(here("../shared/rules.md"), "utf8");
rmSync(here("dist"), { recursive: true, force: true });
writeFileSync(
  here("src/shared.ts"),
  `// Written by generate.mjs from shared/. Do not edit.\n` +
    `export const TABLE = ${JSON.stringify(table, null, 2)} as const;\n` +
    `/** The rules for the AI that runs the buyer agent: a starting text, to use, change or leave out. */\n` +
    `export const rules: string = ${JSON.stringify(rules)};\n`,
);
