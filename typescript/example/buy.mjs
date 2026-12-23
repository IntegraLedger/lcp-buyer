// Buys one thing from a seller that uses the Legal Context Protocol, and shows each step.
//
//   BUY_URL=https://seller.example/report BUYER_KEY_FILE=./buyer.key node buy.mjs      asks, and shows the agreement
//   … ACCEPT=yes node buy.mjs                                  accepts: pays on the ledger, or agrees where a card pays
//   … ACCEPT=yes CARD=pm_… TOKEN_URL=https://… PAY_UP_TO=500 node buy.mjs       and pays by card, up to 5.00 US dollars
//   BUYER_KEY_FILE=… CONTINUE=0x<H> node buy.mjs                                continues a purchase after a crash
//
// The key file holds a test account's private key. To pay on the ledger the account needs the token the seller asks for;
// to pay by card it needs nothing. TOKEN_URL is your own server's: it is sent `{ paymentMethod, amount, currency,
// networkId, expiresAt }`, has your card's processor make a token for that one seller, and answers `{ "token": "…" }`.
import { readFile } from "node:fs/promises";
import { lcpBuyer } from "@integraledger/lcp-buyer";
import { readFrom, saveTo } from "@integraledger/lcp-buyer/folder";
import { Mppx, stripe } from "mppx/client";
import { privateKeyToAccount } from "viem/accounts";

const { BUY_URL, BUYER_KEY_FILE, ACCEPT, CARD, TOKEN_URL, PAY_UP_TO, CONTINUE, ALLOW_HTTP } = process.env;
const folder = "purchases";

async function createToken({ paymentMethod, amount, currency, networkId, expiresAt }) {
  const body = JSON.stringify({ paymentMethod, amount, currency, networkId, expiresAt });
  const answer = await fetch(TOKEN_URL, { method: "POST", headers: { "content-type": "application/json" }, body });
  if (!answer.ok) throw new Error(`no token was made: ${answer.status}`);
  return (await answer.json()).token;
}
const mppx = Mppx.create({ polyfill: false, methods: [stripe.charge({ paymentMethod: CARD, createToken })] });

const buyer = lcpBuyer({
  signer: privateKeyToAccount((await readFile(BUYER_KEY_FILE, "utf8")).trim()),
  ...(CARD ? { card: (asked) => mppx.createCredential(asked) } : {}),
  save: saveTo(folder),
  allowHttp: ALLOW_HTTP === "yes",
});

async function show({ response, agreement, record, ...said }) {
  console.log(JSON.stringify(said, null, 2));
  if (said.goods === "here") console.log(`--- the goods ---\n${await response.text()}`);
}

if (CONTINUE) {
  const record = (await readFrom(folder)).records.find(({ h }) => h === CONTINUE);
  if (record === undefined) throw new Error(`no purchase with the H ${CONTINUE} is in ${folder}/`);
  await show(await buyer.continue(record));
} else {
  const asked = await buyer.ask(BUY_URL);
  await show(asked);
  if (asked.agreement?.text) console.log(`--- the agreement ---\n${asked.agreement.text}---`);

  // Here an AI, a person or a rule reads the agreement and the price, and decides.
  if (asked.outcome === "agreement-offered" && ACCEPT === "yes") {
    let result = await buyer.accept(asked.h);
    await show(result);

    // And here once more, for the price that the seller asks for under the agreement.
    const price = result.prices?.find(
      ({ intent, currency, amount }) =>
        intent === "charge" && currency === "usd" && Number(amount) <= Number(PAY_UP_TO),
    );
    if (result.outcome === "agreed" && CARD && price !== undefined) {
      result = await buyer.accept(asked.h, { pays: price.id });
      await show(result);
    }
  }
}
