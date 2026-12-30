// The two things a buyer's key signs beside a payment itself. Each is EIP-712 typed data in the name of the Legal
// Context Protocol, or three or four lines of text where a ledger's wallets sign text. It names no ledger, and goes
// in a header of its own.
import { canonicalJsonDigest, encodeBase64, hashAtr, writeHashHex } from "@integraledger/lcp-core";
import { hexToBytes } from "viem";
import { failed } from "./errors.js";
import type { Prover } from "./ledger.js";
import type { Hex } from "./types.js";

/**
 * What a signer gave, as a signature's bytes. An empty one is refused, as on a ledger: what it is sent with would
 * prove nothing. On a ledger whose wallets sign text it is over the lines that stand for the typed data.
 */
async function signedBy(signer: Prover, typedData: unknown, lines: string[]): Promise<Uint8Array> {
  if ("signText" in signer) {
    const signed: unknown = await signer.signText([domain.name, ...lines].join("\n"));
    if (!(signed instanceof Uint8Array)) throw failed("wrong-type", "the signer gave no bytes");
    if (signed.length === 0) throw failed("bad-form", "the signer gave an empty signature");
    return signed;
  }
  const signature: unknown = await signer.signTypedData(typedData);
  if (typeof signature !== "string") throw failed("wrong-type", "the signer gave no text");
  if (!/^0x([0-9a-f]{2})+$/i.test(signature)) throw failed("bad-form", "the signer gave no signature in hexadecimal");
  return hexToBytes(signature as Hex);
}

const domain = { name: "Legal Context Protocol", version: "1" } as const;

/** The header that carries a proof of control: standard base64 of the JSON `{ at, signature }`. */
export const PROOF_HEADER = "CONTROL-PROOF";

/**
 * Proves that the buyer holds the key that signed a payment: H, and the present time in UTC to the second. A seller
 * asks for it before it gives goods again, because a payment is public once it is on a ledger.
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
export async function makeProof(signer: Prover, h: string, at: Date): Promise<string> {
  const time = at.toISOString().replace(/\.\d{3}Z$/, "Z");
  const lines = ["Collect again", `H: ${h}`, `At: ${time}`];
  const signature = await signedBy(signer, { ...PROOF_TYPES, message: { h, at: time } }, lines);
  const proof = { at: time, signature: encodeBase64(signature) };
  return encodeBase64(new TextEncoder().encode(JSON.stringify(proof)));
}

/** The header that puts a payment under an agreement: standard base64 of the signature's bytes. */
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
export async function signUnderAgreement(signer: Prover, h: string, payment: Uint8Array): Promise<string> {
  const message = { h, payment: writeHashHex(payment) as Hex };
  const lines = ["Pay under agreement", `H: ${h}`, `Payment: ${message.payment}`];
  return encodeBase64(await signedBy(signer, { ...UNDER_AGREEMENT_TYPES, message }, lines));
}

/**
 * The 32 bytes of a payment presented as an MPP credential: SHA-256 of the credential's JSON in JCS form (RFC 8785).
 */
export const digestOfCredential = (credential: object): Uint8Array => canonicalJsonDigest(credential);

/**
 * The 32 bytes of a payment that only its processor names: SHA-256 of that name's UTF-8 bytes. It is the payment's name
 * and not the card's, for one card pays for many sales. It is never a card number.
 */
export const digestOfName = (name: string): Uint8Array => hashAtr(new TextEncoder().encode(name));
