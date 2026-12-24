// A stand-in seller that uses the Legal Context Protocol: it sells one report, on a public ledger or by card, and answers in
// the words of `LCP-Outcome`. Its ledger is a set of the nonces it has taken, and its card processor a counter. Everything
// else is real: the messages, the signatures, and the connections it loses.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { assembleAtr, decodeBase64, encodeBase64, hashAtr, readHashHex, writeHashHex } from "@integraledger/lcp-core";
import * as evm from "@integraledger/lcp/pairings/mpp-charge-evm";
import * as exact from "@integraledger/lcp/pairings/x402-exact-evm";
import * as mpp from "@integraledger/lcp/protocols/mpp";
import * as x402 from "@integraledger/lcp/protocols/x402";
import { readSignedAct } from "@integraledger/lcp/rails/evm";
import {
  PROOF_HEADER,
  PROOF_TYPES,
  UNDER_AGREEMENT_HEADER,
  UNDER_AGREEMENT_TYPES,
  digestOfCredential,
} from "@integraledger/lcp-buyer";
import { bytesToHex, recoverTypedDataAddress } from "viem";

export const TOKEN = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"; // USDC on Base Sepolia
export const NETWORK = "eip155:84532";
const ACCOUNT = "0x00000000000000000000000000000000000000a1";
const DOMAIN = { name: "USDC", version: "2" };

/**
 * `sells`: "on-ledger" for 0.01 USDC, "by-card" for 5.00 US dollars once the agreement stands, or "either". `plan`: what the
 * next card payments meet, one word each, and `yes` when it is empty. `words`: whether it sends `LCP-Outcome`. `wants`: whether it
 * asks for the signature that puts a card's payment under the agreement. `asksForProof`: whether it gives goods again only for a
 * proof of control. `goods` of the seller, and `refuses`: `cut` or `endless` for the next goods it gives, and for the page of its next refusal. `agreement`: `lost` or `changed` at its link. `content`: the bytes of the seller's terms. `address`: where its links say that it is, when that is not
 * where it listens.
 */
export async function openSeller({
  sells = "by-card",
  words = true,
  wants = true,
  asksForProof = false,
  funded = true,
  agreement = "kept",
  content = new TextEncoder().encode("One report, for 5.00 US dollars by card or 0.01 USDC.\n"),
  address,
} = {}) {
  const sales = new Map();
  const seller = {
    plan: [],
    cents: "500",
    units: "10000",
    funded,
    ledger: new Set(),
    charges: 0,
    cards: [],
    proofs: 0,
    sales,
  };

  function newSale() {
    const atr = assembleAtr({ id: randomUUID(), issued: "2026-12-23T00:00:00Z", content });
    const h = writeHashHex(hashAtr(atr));
    const sale = { h, atr, state: "open", link: `${address ?? seller.url}/agreements/${h}` };
    sales.set(h, sale);
    return sale;
  }

  const expires = () => new Date(Date.now() + 60_000).toISOString();
  const roles = { "on-ledger": ["charge"], "by-card": ["agreement"], either: ["agreement", "charge"] }[sells];
  const amountOf = (role) => (role === "agreement" ? "0" : seller.units);

  function challengeFor({ h, link }, role) {
    const terms = {
      amount: amountOf(role),
      currency: TOKEN,
      recipient: ACCOUNT,
      network: NETWORK,
      decimals: 6,
      ...DOMAIN,
    };
    const request = mpp.encodeRequest(evm.requestFor(terms));
    const bound = evm.challengeFor(readHashHex(h), role, NETWORK, TOKEN);
    const challenge = { ...bound, method: "evm", intent: "charge", request, expires: expires() };
    return mpp.placeLegalContext(challenge, readHashHex(h), link);
  }
  function requiredFor({ h, link }) {
    const way = {
      scheme: "exact",
      network: NETWORK,
      asset: TOKEN,
      payTo: ACCOUNT,
      maxTimeoutSeconds: 60,
      extra: DOMAIN,
    };
    const accepts = roles.map((role) => ({ ...way, amount: amountOf(role) }));
    const required = { x402Version: 2, resource: { url: `${seller.url}/x402` }, accepts };
    return x402.placeLegalContext(required, readHashHex(h), link);
  }
  const offerHeaders = (protocol, sale) =>
    protocol === "mpp"
      ? { [mpp.HEADERS.challenge]: roles.map((role) => mpp.encodeChallengeHeader(challengeFor(sale, role))).join(", ") }
      : { [x402.HEADERS.paymentRequired]: x402.encodePaymentRequiredHeader(requiredFor(sale)) };
  /** The request for the card's payment, which is this seller's own. */
  const cardChallenge = ({ h }) =>
    mpp.encodeChallengeHeader({
      id: `card.${h}.${seller.cents}`,
      realm: "the seller",
      method: "stripe",
      intent: "charge",
      request: mpp.encodeRequest({ amount: seller.cents, currency: "usd", methodDetails: { networkId: "stand-in" } }),
      description: 'A 5" report, whole',
      expires: expires(),
    });

  const receipt = (reference) => {
    const said = { method: "stand-in", reference, status: "success", timestamp: new Date().toISOString() };
    return { "Payment-Receipt": Buffer.from(JSON.stringify(said)).toString("base64url") };
  };
  const paymentResponse = (said) => ({
    "PAYMENT-RESPONSE": encodeBase64(new TextEncoder().encode(JSON.stringify(said))),
  });

  /** What a request presents: an act on the ledger, or a card's payment, and for which sale. */
  function presented(headers) {
    const signature = headers[x402.HEADERS.paymentSignature.toLowerCase()];
    if (signature !== undefined) {
      const payment = x402.decodePaymentSignatureHeader(signature);
      const h = writeHashHex(x402.readPaymentPayload(payment).hash);
      const agrees = payment.accepted.amount === "0";
      return {
        protocol: "x402",
        h,
        nonce: h,
        agrees,
        act: exact.signedActFromPayload(payment.payload, payment.accepted),
      };
    }
    if (!headers.authorization?.startsWith(mpp.SCHEME)) return undefined;
    const credential = mpp.decodeCredentialHeader(headers.authorization);
    const { id, request } = credential.challenge;
    if (id.startsWith("card.")) return { protocol: "mpp", h: id.split(".")[1], card: credential };
    const h = writeHashHex(mpp.readCredential(credential).hash);
    const act = evm.signedActFromPayload(credential.payload, mpp.decodeRequest(request));
    const role = roles.find((one) => evm.challengeFor(readHashHex(h), one, NETWORK, TOKEN).id === id);
    return {
      protocol: "mpp",
      h,
      nonce: writeHashHex(evm.nonceFor(readHashHex(h), role, NETWORK, TOKEN)),
      agrees: role === "agreement",
      act,
    };
  }

  async function signedBy(types, message, signature) {
    if (signature === undefined) return undefined;
    const by = await recoverTypedDataAddress({ ...types, message, signature: bytesToHex(decodeBase64(signature)) });
    return by.toLowerCase();
  }

  /** An act on the ledger: it makes the agreement, or pays. */
  async function takeAct({ protocol, h, nonce, agrees, act }, headers, say) {
    const sale = sales.get(h);
    const { hash, signer } = await readSignedAct(act, NETWORK);
    if (writeHashHex(hash) !== nonce) return say("not-taken", 402, { reason: "the act does not carry H" });
    const landed = seller.ledger.has(`${signer}${nonce}`);
    if (sale.state === "ended") return say("ended", 409, { reason: "the sale has ended" });
    if (!landed && !seller.funded) {
      const refusal = protocol === "x402" ? paymentResponse({ success: false, errorReason: "insufficient_funds" }) : {};
      return say("not-taken", 402, { reason: "no funds" }, { ...offerHeaders(protocol, sale), ...refusal });
    }
    if (seller.refuses !== undefined) return say("seller-refused", 403, "not today");
    seller.ledger.add(`${signer}${nonce}`);
    const transaction = `0x${h.slice(2).split("").reverse().join("")}`;
    const named =
      protocol === "x402" ? paymentResponse({ success: true, transaction, network: NETWORK }) : receipt(transaction);
    if (agrees) {
      if (sale.state === "charging") return say("off-chain", 409, { reason: "the card is being charged" });
      if (sale.state === "settled") return say("ended", 409, { reason: "the sale has settled" });
      Object.assign(sale, { state: "agreed", agreedBy: signer });
      const asks = protocol === "mpp" ? { [mpp.HEADERS.challenge]: cardChallenge(sale) } : named;
      return say("agreed", 402, { h, agreement: transaction }, asks);
    }
    if (landed && asksForProof) {
      const { at, signature } = JSON.parse(
        Buffer.from(headers[PROOF_HEADER.toLowerCase()] ?? "e30=", "base64").toString(),
      );
      seller.proofs++;
      if ((await signedBy(PROOF_TYPES, { h, at }, signature)) !== signer)
        return say("proof-needed", 403, { reason: "no proof" });
    }
    return say("settled", 200, "the report\n", named);
  }

  /** A card's payment, under an agreement that stands. */
  async function takeCard({ h, card }, headers, say, lose) {
    const sale = sales.get(h);
    const next = seller.plan.shift() ?? "yes";
    const signature = headers[UNDER_AGREEMENT_HEADER.toLowerCase()];
    seller.cards.push({ credential: headers.authorization, signature });
    if (next === "says-ended" || sale.state === "ended") return say("ended", 409, { reason: "the sale has ended" });
    if (wants) {
      const by = await signedBy(UNDER_AGREEMENT_TYPES, { h, payment: bytesToHex(digestOfCredential(card)) }, signature);
      if (by !== sale.agreedBy)
        return say("not-taken", 403, { reason: `signed by ${by}, and the agreement by ${sale.agreedBy}` });
    }
    if (next === "owed")
      return say("agreed", 402, { reason: "another card" }, { [mpp.HEADERS.challenge]: cardChallenge(sale) });
    if (next === "refused") return say("not-taken", 402, { reason: "the card was refused" });
    if (sale.state !== "settled") {
      sale.reference ??= `charge-${++seller.charges}`;
      sale.state = next === "slow" ? "charging" : "settled";
    }
    if (next === "slow") return say("still-working", 504, { reason: "the processor has not answered" });
    if (next === "lost") return lose();
    return say("settled", 200, "the report\n", receipt(sale.reference));
  }

  /** An answer whose body is `cut` on its way, or `endless`. It is longer than what is read of a refusal's own words. */
  function giveBroken(response, how, status, headers) {
    response.writeHead(status, { ...headers, "Content-Length": "200000" }).write("the report".repeat(10_000));
    if (how === "cut") setTimeout(() => response.destroy(), 50);
  }

  const server = createServer(async (request, response) => {
    const say = (word, status, body, headers = {}) => {
      const outcome = words && word !== undefined ? { "LCP-Outcome": word } : {};
      const which = { settled: "goods", "seller-refused": "refuses" }[word];
      const how = seller[which];
      if (how !== undefined) {
        seller[which] = undefined;
        return giveBroken(response, how, status, { ...outcome, ...headers });
      }
      const written = typeof body === "string" ? body : JSON.stringify(body);
      response.writeHead(status, { ...outcome, ...headers }).end(written);
    };
    const [, first, h] = request.url.split("/");
    if (first === "agreements") {
      if (agreement === "lost") return response.writeHead(404).end();
      return response.end(agreement === "changed" ? "Another text\n" : sales.get(h).atr);
    }
    if (first === "free") return response.end("free of charge");
    if (first === "closed") return say(undefined, 403, { reason: "closed today" });
    if (first === "plain")
      return say(
        undefined,
        402,
        {},
        { "WWW-Authenticate": 'Payment id="1", realm="r", method="m", intent="charge", request="e30"' },
      );
    const payment = presented(request.headers);
    if (payment === undefined) return say(undefined, 402, {}, offerHeaders(first, newSale()));
    if (payment.card !== undefined) return takeCard(payment, request.headers, say, () => request.socket.destroy());
    return takeAct(payment, request.headers, say);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  seller.url = `http://127.0.0.1:${server.address().port}`;
  seller.close = () => {
    server.closeAllConnections();
    server.close();
  };
  return seller;
}
