// The act both protocols pay with on EVM networks: an EIP-3009 authorization, whose nonce carries H. The token takes each
// signer's nonce once, so a signer's H is paid at most once however often the payment is sent.
import { hashesEqual } from "@integraledger/lcp-core";
import {
  buildTransferWithAuthorization,
  encodeSignedAct,
  readSignedAct,
  type Eip3009Domain,
} from "@integraledger/lcp/rails/evm";
import type { Hex, Signer } from "./types.js";

/** What an authorization pays: a whole number of the token's smallest unit, to an account, in a token. */
export interface Terms {
  amount: string;
  asset: string;
  payTo: string;
}

/** Why no authorization can be signed for these terms, or undefined when one can. */
export function whyNot(terms: Terms): string | undefined {
  if (!/^(0|[1-9][0-9]*)$/.test(terms.amount)) return `the amount is not a whole number: ${terms.amount}`;
  for (const name of ["asset", "payTo"] as const) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(terms[name])) return `${name} is not an address: ${terms[name]}`;
  }
  return undefined;
}

/** Signs an authorization usable until `until`, reads its nonce back, and gives the signed act's bytes. */
export async function signAct(
  signer: Signer,
  domain: Eip3009Domain,
  terms: Terms,
  nonce: Uint8Array,
  until: Date,
): Promise<Uint8Array> {
  const typed = buildTransferWithAuthorization(
    domain,
    {
      from: signer.address,
      to: terms.payTo as Hex,
      value: BigInt(terms.amount),
      validAfter: 0n,
      validBefore: BigInt(Math.floor(until.getTime() / 1000)),
    },
    nonce,
  );
  const act = encodeSignedAct({
    domain: typed.domain,
    message: typed.message,
    signature: await signer.signTypedData(typed),
  });
  const { hash } = await readSignedAct(act);
  if (!hashesEqual(hash, nonce)) throw new Error("the signed payment does not carry H");
  return act;
}
