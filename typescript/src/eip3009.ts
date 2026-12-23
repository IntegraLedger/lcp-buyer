// The act both protocols pay with on EVM networks: an EIP-3009 authorization, whose nonce carries H. The token takes each
// signer's nonce once, so a signer's H is paid at most once however often the payment is sent.
import { canonicalJsonDigest, hashesEqual, writeHashHex } from "@integraledger/lcp-core";
import {
  buildTransferWithAuthorization,
  encodeSignedAct,
  readSignedAct,
  type Eip3009Domain,
} from "@integraledger/lcp/rails/evm";
import { findDefaultAsset } from "@x402/evm";
import { formatUnits } from "viem";
import type { Hex, Price, Signer } from "./types.js";

/** The hash that names a price. */
export const nameOf = (request: object): string => writeHashHex(canonicalJsonDigest(request));

/** Why no authorization can be signed for these terms, or undefined when one can. */
export function whyNot({
  amount,
  currency,
  to,
  seconds,
}: {
  amount: string;
  currency: string;
  to: string;
  seconds: number;
}): string | undefined {
  if (!/^(0|[1-9][0-9]*)$/.test(amount)) return `the amount is not a whole number: ${amount}`;
  for (const [name, value] of Object.entries({ token: currency, account: to })) {
    if (!/^0x[0-9a-fA-F]{40}$/.test(value)) return `the ${name} is not an address: ${value}`;
  }
  // The last is a date no clock can write.
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || seconds > 1e12)
    return `no signature can be made for ${seconds} seconds`;
  return undefined;
}

/** The amount in words, for a token that x402 itself lists on that network. */
export function textOf(network: string, token: string, amount: string): { text?: string } {
  const known = findDefaultAsset(token, network as `${string}:${string}`);
  return known === undefined
    ? {}
    : { text: `${formatUnits(BigInt(amount), known.decimals)} ${known.symbol ?? known.name}` };
}

/** Signs an authorization usable until `until`, reads its nonce back, and gives the signed act's bytes. */
export async function signAct(
  signer: Signer,
  domain: Eip3009Domain,
  price: Price,
  nonce: Uint8Array,
  until: Date,
): Promise<Uint8Array> {
  const typed = buildTransferWithAuthorization(
    domain,
    {
      from: signer.address,
      to: price.to as Hex,
      value: BigInt(price.amount),
      validAfter: 0n,
      validBefore: BigInt(Math.floor(until.getTime() / 1000)),
    },
    nonce,
  );
  const signature = await signer.signTypedData(typed);
  const act = encodeSignedAct({ domain: typed.domain, message: typed.message, signature });
  const { hash } = await readSignedAct(act);
  if (!hashesEqual(hash, nonce)) throw new Error("the signed payment does not carry H");
  return act;
}
