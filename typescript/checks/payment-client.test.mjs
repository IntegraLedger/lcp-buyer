// `mppx`, the payment client the README names, as `card`: what it refuses by itself it refuses through this package too, and what a
// buyer signs stands for one thing alone.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readHashHex } from "@integraledger/lcp-core";
import { HEADERS } from "@integraledger/lcp/protocols/mpp";
import * as x402 from "@integraledger/lcp/protocols/x402";
import { buildAct } from "@integraledger/lcp/rails/evm";
import { PROOF_TYPES, UNDER_AGREEMENT_TYPES, payersOf, readOffered } from "@integraledger/lcp-buyer";
import { DEFAULT_ASSETS, findDefaultAsset } from "@x402/evm";
import { Mppx, stripe, tempo } from "mppx/client";
import { formatUnits, hashTypedData } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { LIMIT, agreed, asks, cardRequest, isBought, say } from "./meet.mjs";
import { NETWORK, TOKEN } from "./seller.mjs";

const account = privateKeyToAccount(generatePrivateKey());
const byCard = stripe.charge({ paymentMethod: "pm_card", createToken: async () => "spt_1" });

/** The client by itself, given the seller's own answer, and then through this package; at a seller of that address. */
async function both(t, client, request, host) {
  const own = Object.defineProperty(
    new Response("{}", { status: 402, headers: { [HEADERS.challenge]: request } }),
    "url",
    {
      value: `${host}/mpp`,
    },
  );
  const alone = await client.createCredential(own).then(
    () => undefined,
    ({ message }) => message,
  );
  let real;
  const answers = ({ pays, byCard: paid }) => (paid ? say("settled", 200, "goods") : pays ? asks(request) : undefined);
  const { seller, settings } = await agreed(t, { answers });
  real = seller.url;
  const { lcpBuyer } = await import("@integraledger/lcp-buyer");
  const fetching = (url, init) => settings.fetch(String(url).replace(host, real), init);
  const buyer = lcpBuyer({ ...settings, fetch: fetching, card: (asked) => client.createCredential(asked) });
  const { h } = await buyer.ask(`${host}/mpp`);
  const { prices } = await buyer.accept(h);
  const pay = () => buyer.accept(h, { pays: prices[0].id });
  return { alone, prices, pay };
}

describe("a stock payment client as `card`", { concurrency: true, timeout: LIMIT }, () => {
  it("pays the price that was named", async (t) => {
    const client = Mppx.create({ polyfill: false, methods: [byCard] });
    const { alone, pay } = await both(t, client, cardRequest(), "https://seller.example");
    assert.equal(alone, undefined);
    isBought(await pay());
  });

  it("https alone, and a seller at http: it refuses, as it does by itself", async (t) => {
    const client = Mppx.create({ polyfill: false, requireHttps: true, methods: [byCard] });
    const { alone, pay } = await both(t, client, cardRequest(), "http://seller.example");
    assert.match(alone, /HTTPS is required/);
    await assert.rejects(pay(), { message: alone });
  });

  it("a proof for another server's name: it refuses, as it does by itself", async (t) => {
    const client = Mppx.create({ polyfill: false, methods: [tempo.charge({ account })] });
    const request = cardRequest(
      { amount: "0", currency: TOKEN, recipient: TOKEN, methodDetails: { chainId: 42431 } },
      { method: "tempo", realm: "bank.example" },
    );
    const { alone, pay } = await both(t, client, request, "https://seller.example");
    assert.match(alone, /bank\.example/);
    await assert.rejects(pay(), { message: alone });
  });

  it("a subscription is shown as one: its intent, and how often until when", async (t) => {
    const client = Mppx.create({ polyfill: false, methods: [tempo.subscription({ account })] });
    const terms = { periodCount: "1", periodUnit: "day", subscriptionExpires: "2036-12-23T00:00:00.000Z" };
    const accessKey = { accessKeyAddress: TOKEN, keyType: "secp256k1" };
    const request = cardRequest(
      { amount: "1000000", currency: TOKEN, recipient: TOKEN, ...terms, methodDetails: { chainId: 42431, accessKey } },
      {
        method: "tempo",
        intent: "subscription",
        realm: "seller.example",
        id: Buffer.alloc(32, 7).toString("base64url"),
      },
    );
    const { prices, pay } = await both(t, client, request, "https://seller.example");
    assert.equal(prices[0].intent, "subscription");
    assert.equal(prices[0].request.subscriptionExpires, terms.subscriptionExpires);
    isBought(await pay());
  });
});

it("a payment, the same on another network, a proof of control and a payment under an agreement are four things", () => {
  const h = `0x${"11".repeat(32)}`;
  const domain = { name: "USDC", version: "2", chainId: 84532n, verifyingContract: TOKEN };
  const terms = { from: TOKEN, to: TOKEN, value: 1n, validAfter: 0n, validBefore: 9n };
  const { toSign: payment } = buildAct({ domain, ...terms }, readHashHex(h));
  const signed = [
    payment,
    { ...payment, domain: { ...payment.domain, chainId: 8453n } },
    { ...PROOF_TYPES, message: { h, at: "2026-12-23T00:00:00Z" } },
    { ...UNDER_AGREEMENT_TYPES, message: { h, payment: h } },
  ];
  assert.equal(new Set(signed.map(hashTypedData)).size, 4);
});

describe("the tokens that x402 lists", () => {
  /** The words of a price in this token, in an offer of a seller's. */
  const textFor = (network, asset, amount) => {
    const way = { scheme: "exact", network, asset, amount, payTo: TOKEN, maxTimeoutSeconds: 60 };
    const accepts = [{ ...way, extra: { name: "A token", version: "1" } }];
    const required = { x402Version: 2, resource: { url: "https://seller.example/report" }, accepts };
    const offer = x402.placeLegalContext(required, new Uint8Array(32), "https://seller.example/agreement");
    const headers = { [x402.HEADERS.paymentRequired]: x402.encodePaymentRequiredHeader(offer) };
    const { prices } = readOffered(new Response(null, { status: 402, headers }), payersOf({ signer: account }));
    return prices[0].text;
  };

  it("every one is in words as x402's own package has it, and no other is", () => {
    const listed = Object.entries(DEFAULT_ASSETS).flatMap(([network, tokens]) =>
      tokens.map(({ asset }) => [network, asset]),
    );
    assert.ok(listed.length >= 48, `${listed.length}`);
    for (const [network, asset] of listed) {
      const { symbol, decimals } = findDefaultAsset(asset, network);
      for (const token of [asset, asset.toLowerCase()])
        assert.equal(textFor(network, token, "12345678"), `${formatUnits(12345678n, decimals)} ${symbol}`);
      const elsewhere = listed.find(
        ([other, its]) => other !== network && its.toLowerCase() !== asset.toLowerCase(),
      )[0];
      assert.equal(textFor(elsewhere, asset, "1"), undefined);
    }
    assert.equal(textFor(NETWORK, `${TOKEN.slice(0, -1)}0`, "1"), undefined);
  });
});
