// The two things a buyer's key signs beside a payment itself. Each is EIP-712 typed data in the name of the Legal Context
// Protocol, names no ledger, and goes in a header of its own.
import { createHash } from "node:crypto";
import { canonicalJsonDigest, encodeBase64, writeHashHex } from "@integraledger/lcp-core";
import { hexToBytes } from "viem";
import type { Hex, Signer } from "./types.js";

const domain = { name: "Legal Context Protocol", version: "1" } as const;

/** The header that carries a proof of control: standard base64 of the JSON `{ at, signature }`. */
export const PROOF_HEADER = "CONTROL-PROOF";

/**
 * Proves that the buyer holds the key that signed a payment: H, and the present time in UTC to the second. A seller asks
 * for it before it gives goods again, because a payment is public once it is on a ledger.
 */
export const PROOF_TYPES = {
  domain,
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
  const proof = { at: time, signature: encodeBase64(hexToBytes(signature)) };
  return encodeBase64(new TextEncoder().encode(JSON.stringify(proof)));
}

/** The header that puts a payment under an agreement: standard base64 of the signature's 65 bytes. */
export const UNDER_AGREEMENT_HEADER = "LCP-Payment-Signature";

/**
 * Puts a payment that stands on no public ledger, such as a card's, under an agreement that does: H, and the 32 bytes
 * that stand for the payment. The key that signed the agreement signs it.
 */
export const UNDER_AGREEMENT_TYPES = {
  domain,
  types: {
    PayUnderAgreement: [
      { name: "h", type: "bytes32" },
      { name: "payment", type: "bytes32" },
    ],
  },
  primaryType: "PayUnderAgreement",
} as const;

/** The value of the `LCP-Payment-Signature` header for a payment made under the agreement with this H. */
export async function signUnderAgreement(signer: Signer, h: string, payment: Uint8Array): Promise<string> {
  const message = { h, payment: writeHashHex(payment) as Hex };
  return encodeBase64(hexToBytes(await signer.signTypedData({ ...UNDER_AGREEMENT_TYPES, message })));
}

/** The 32 bytes of a payment presented as an MPP credential: SHA-256 of the credential's JSON in JCS form (RFC 8785). */
export const digestOfCredential = (credential: object): Uint8Array => canonicalJsonDigest(credential);

/**
 * The 32 bytes of a payment that only its processor names: SHA-256 of that name's UTF-8 bytes. It is the payment's name
 * and not the card's, for one card pays for many sales. It is never a card number.
 */
export const digestOfName = (name: string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(name, "utf8").digest());
