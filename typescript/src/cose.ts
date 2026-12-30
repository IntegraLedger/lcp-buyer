// A text signed as a wallet of Cardano signs one: CIP-30's `signData`, which is COSE's form (CIP-8). The key signs the
// text inside a frame of COSE's, so that what it signed can be read as no transaction.
import { failed } from "./errors.js";

const text = (value: string) => new TextEncoder().encode(value);
const joined = (...parts: (Uint8Array | number[])[]) => Uint8Array.from(parts.flatMap((part) => [...part]));
/** Bytes, or with `kind` 0x60 a text, as CBOR writes them: the length first. */
function sized(bytes: Uint8Array, kind = 0x40): Uint8Array {
  const { length } = bytes;
  if (length < 24) return joined([kind + length], bytes);
  return length < 256 ? joined([kind + 24, length], bytes) : joined([kind + 25, length >> 8, length & 255], bytes);
}

/** The two values that a wallet gives, one behind the other: its `signature`, a COSE_Sign1, and its `key`, a COSE_Key. */
export async function signedAsText(
  said: string,
  address: Uint8Array,
  publicKey: Uint8Array,
  sign: (bytes: Uint8Array) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const payload = sized(text(said));
  // A map of two: the algorithm (1) is EdDSA (-8), and the address of who signs.
  const head = sized(joined([0xa2, 0x01, 0x27], sized(text("address"), 0x60), sized(address)));
  const framed = joined([0x84], sized(text("Signature1"), 0x60), head, sized(new Uint8Array()), payload);
  const signature = await sign(Uint8Array.from(framed));
  const key = await crypto.subtle.importKey("raw", Uint8Array.from(publicKey), "Ed25519", false, ["verify"]);
  if (!(await crypto.subtle.verify("Ed25519", key, Uint8Array.from(signature), framed)))
    throw failed("wrong-signer", "the text is not signed by the key that `publicKey` is");
  // A list of four: the head, a map that says that the text stands as it is (`hashed` is false), the text, and the
  // signature.
  const signed = joined([0x84], head, [0xa1], sized(text("hashed"), 0x60), [0xf4], payload, sized(signature));
  // A map of four: the kind of key (1) is an octet key pair (1), the algorithm (3) is EdDSA (-8), the curve (-1) is
  // Ed25519 (6), and the key itself (-2).
  return joined(signed, [0xa4, 0x01, 0x01, 0x03, 0x27, 0x20, 0x06, 0x21], sized(publicKey));
}
