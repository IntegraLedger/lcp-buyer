// A stand-in for a ledger that takes a second payment for the same H, as all do but EVM's tokens, and its part, as a developer is
// given one. An act is a line of JSON with H in it, signed as a text. The ledger cannot move 0.
import assert from "node:assert/strict";
import { decodeBase64, encodeBase64, writeHashHex } from "@integraledger/lcp-core";
import { hexToBytes, recoverMessageAddress } from "viem";

export const LEDGER = "stand-in:test";
export const COIN = "coin";
export const METHOD = "standin";

/** What an act says, and who signed it. */
export async function readAct(written) {
  const { said, signature } = JSON.parse(new TextDecoder().decode(decodeBase64(written)));
  return { ...JSON.parse(said), signer: await recoverMessageAddress({ message: said, signature }) };
}

/** `facts` gives the fee, and the act's end where the ledger goes by no clock. `sign` signs a text. */
export function standIn({ address, facts, sign, until: own, isEstimated }) {
  const pay = async ({ amount, to }, h, { now, seconds }, payloadOf) => {
    const { fee, until: about } = await facts({ seconds });
    if (typeof fee !== "bigint") throw Object.assign(new Error("`facts` gave no fee"), { code: "wrong-type" });
    const until = own ?? about ?? new Date((Math.floor(now / 1000) + seconds) * 1000);
    const said = JSON.stringify({ h: writeHashHex(h), nonce: crypto.randomUUID(), from: address, to, amount, until });
    return async () => {
      const act = encodeBase64(new TextEncoder().encode(JSON.stringify({ said, signature: await sign(said) })));
      const read = await readAct(act);
      assert.deepEqual([read.signer, read.h, read.to, read.amount], [address, writeHashHex(h), to, amount]);
      return {
        payload: payloadOf(act),
        until,
        ...(isEstimated || about !== undefined ? { untilIsEstimated: true } : {}),
      };
    };
  };
  const whyNot = (amount) => (amount === "0" ? "this ledger cannot move nothing" : undefined);
  return () => ({
    address,
    prover: { signText: async (text) => hexToBytes(await sign(text)) },
    x402: {
      ...{ isLeast: ({ amount }) => amount === "1", whyNot: ({ amount }) => whyNot(amount) },
      prepare: ({ amount, payTo }, h, life) => pay({ amount, to: payTo }, h, life, (act) => ({ act })),
    },
    mpp: {
      ...{ method: METHOD, network: ({ network }) => network, agreesOnly: () => false },
      whyNot: ({ request }) => whyNot(request.amount),
      prepare: ({ request: { amount, recipient: to } }, h, life) =>
        pay({ amount, to }, h, life, (act) => ({ type: "act", act })),
    },
  });
}
