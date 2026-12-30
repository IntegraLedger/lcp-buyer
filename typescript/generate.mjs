// Writes src/shared.ts from shared/outcomes.json and shared/rules.md, the one table and the one text that every
// language's package is made from, and from the tokens that x402 itself lists. It empties dist/ too, so that a build holds
// nothing of the one before.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { DEFAULT_ASSETS } from "@x402/evm";

const here = (path) => new URL(path, import.meta.url);
const table = JSON.parse(readFileSync(here("../shared/outcomes.json"), "utf8"));
const rules = readFileSync(here("../shared/rules.md"), "utf8");
const tokens = Object.entries(DEFAULT_ASSETS).flatMap(([network, listed]) =>
  listed.map(({ asset, symbol, decimals }) => [`${network} ${asset.toLowerCase()}`, { symbol, decimals }]),
);
rmSync(here("dist"), { recursive: true, force: true });
writeFileSync(
  here("src/shared.ts"),
  `// Written by generate.mjs from shared/. Do not edit.\n` +
    `export const TABLE = ${JSON.stringify(table, null, 2)} as const;\n` +
    `/** The tokens that x402 lists, by their network and their address in lower case. */\n` +
    `export const TOKENS: Record<string, { symbol: string; decimals: number }> = ` +
    `${JSON.stringify(Object.fromEntries(tokens), null, 2)};\n` +
    `/** The rules for the AI that runs the buyer agent: a starting text, to use, change or leave out. */\n` +
    `export const rules: string = ${JSON.stringify(rules)};\n`,
);
