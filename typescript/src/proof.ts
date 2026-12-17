import { encodeBase64 } from "@integraledger/lcp-core";
import { hexToBytes } from "viem";
import type { Signer } from "./types.js";

/** The header that carries a proof of control: standard base64 of the JSON `{ at, signature }`. */
export const PROOF_HEADER = "CONTROL-PROOF";

/**
 * What a signer signs, as EIP-712 typed data, to prove that it holds the key that signed a payment, with `message`
 * `{ h, at }`: H, and the present time in UTC to the second. A seller asks for it before it gives goods again, because
 * a payment is public once it is on a ledger.
 */
export const PROOF_TYPES = {
  domain: { name: "Legal Context Protocol", version: "1" },
  types: {
    CollectAgain: [
      { name: "h", type: "bytes32" },
      { name: "at", type: "string" },
    ],
  },
  primaryType: "CollectAgain",
} as const;

/** The value of the `CONTROL-PROOF` header for the payment with this H. */
export async function makeProof(signer: Signer, h: string, at: Date): Promise<string> {
  const time = at.toISOString().replace(/\.\d{3}Z$/, "Z");
  const signature = await signer.signTypedData({ ...PROOF_TYPES, message: { h, at: time } });
  return encodeBase64(new TextEncoder().encode(JSON.stringify({ at: time, signature: encodeBase64(hexToBytes(signature)) })));
}
