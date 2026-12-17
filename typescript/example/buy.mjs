// Buys one thing from a seller that uses the Legal Context Protocol, and shows each step.
//
//   BUY_URL=https://seller.example/report BUYER_KEY_FILE=./buyer.key node buy.mjs            asks, and shows the agreement
//   BUY_URL=... BUYER_KEY_FILE=... ACCEPT=yes node buy.mjs                                   asks, accepts and pays
//   BUYER_KEY_FILE=... CONTINUE=0x<H> node buy.mjs                                           continues a purchase
//
// The key file holds a test account's private key. The account needs the token the seller asks for, and no gas.
import { readFile } from "node:fs/promises";
import { privateKeyToAccount } from "viem/accounts";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";

const { BUY_URL, BUYER_KEY_FILE, ACCEPT, CONTINUE, ALLOW_HTTP } = process.env;
const folder = "purchases";
const signer = privateKeyToAccount((await readFile(BUYER_KEY_FILE, "utf8")).trim());
const buyer = lcpBuyer({ signer, save: saveTo(folder), allowHttp: ALLOW_HTTP === "yes" });

async function show({ response, agreement, record, ...said }) {
  console.log(JSON.stringify(said, null, 2));
  if (agreement?.text) console.log(`\n--- the agreement ---\n${agreement.text}\n---\n`);
  if (said.outcome === "bought" && said.goods === "here") console.log(`--- the goods ---\n${await response.text()}`);
}

if (CONTINUE) {
  const record = (await readFrom(folder)).find(({ h }) => h === CONTINUE);
  if (record === undefined) throw new Error(`no purchase with the H ${CONTINUE} is in ${folder}/`);
  await show(await buyer.continue(record));
} else {
  const asked = await buyer.ask(BUY_URL);
  await show(asked);
  // Here an AI, a person or a rule reads the agreement and the price, and decides.
  if (asked.outcome === "agreement-offered" && ACCEPT === "yes") await show(await buyer.accept(asked.h));
}
