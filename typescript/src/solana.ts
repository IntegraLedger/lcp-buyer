// Solana, by x402's `exact` and by MPP's method `solana`. An act is one transfer of a token with H in a memo beside
// it, in a transaction whose fee the seller's side pays. It lives as long as the ledger holds the blockhash that it
// names: that is a number of blocks and no time, and nobody can choose another.
import { hashesEqual } from "@integraledger/lcp-core";
import * as byMpp from "@integraledger/lcp/pairings/mpp-charge-solana";
import * as byX402 from "@integraledger/lcp/pairings/x402-exact-solana";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  buildAct,
  encodeSignedAct,
  hashInPlace,
  isNetwork,
  isSignatureOver,
  readSignedAct,
  tokenAccountOf,
} from "@integraledger/lcp/rails/solana";
import { isAddress } from "@solana/kit";
import { failed } from "./errors.js";
import type { Account, Ledger, Life, MadeAct } from "./ledger.js";
import { roughEnd } from "./life.js";
import { PAYS_ITSELF, PAYS_ITS_FEE, holdTo, whyNotWhole } from "./parts.js";
import type { Json } from "./types.js";
import { textIn } from "./values.js";

/** What an act needs that no offer says. Any node gives both. */
export interface SolanaFacts {
  /**
   * The latest blockhash, by `getLatestBlockhash` at the commitment `confirmed`. Ask for it each time and never keep
   * one, for the act lives by its age. One at `finalized` is some 32 blocks older.
   */
  blockhash: string;
  /** How many decimals the token has, by `getTokenSupply`. */
  decimals: number;
}

export interface SolanaAccount {
  /** The account whose tokens pay, and not its token account. */
  address: string;
  facts(asked: { token: string; seconds: number; signal: AbortSignal }): Promise<SolanaFacts>;
  /** Signs these bytes as they stand, and gives the signature's 64 bytes. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

/** What either protocol asks for. */
interface Asked {
  network: string;
  token: string;
  payTo: string;
  amount: string;
  feePayer: string;
}

const askedByX402 = ({ network, asset: token, payTo, amount, extra }: PaymentRequirements): Asked => {
  const feePayer = textIn(extra?.["feePayer"]) ?? "";
  return { network, token, payTo, amount, feePayer };
};
const askedByMpp = (request: Json): Asked => {
  const { network, currency: token, recipient: payTo, amount, feePayer } = byMpp.termsOf(request);
  return { network, token, payTo, amount, feePayer };
};
const NOT_H = "its memo is not the H of the agreement";

/**
 * About how many seconds an act lives: 150 blocks, which took 32 to 36 seconds on both networks when it was measured,
 * in December 2026. Its end is told as twice that, which also covers the 60 seconds that they took before.
 */
const LIVES = 40;
/** The work that the ledger may do for an act, by x402's own client. An act takes 17388 units. */
const WORK = { computeUnitLimit: 20_000, microLamportsPerComputeUnit: 1n };

/** An account on Solana, as `ledgers` takes it for the CAIP-2 name of one of its networks. */
export function solana(account: SolanaAccount): Account {
  const { address } = account;
  if (!isAddress(address)) throw failed("bad-form", `this is not an account of Solana: ${address}`);

  const whyNot = ({ token, payTo, amount, feePayer }: Asked): string | undefined => {
    for (const [name, value] of Object.entries({ token, account: payTo, "fee's payer": feePayer }))
      if (!isAddress(value)) return `the ${name} is not an address of Solana: ${value}`;
    if (payTo === address) return PAYS_ITSELF;
    if (feePayer === address) return PAYS_ITS_FEE;
    return whyNotWhole(amount);
  };

  async function prepare(
    { network, token, payTo, amount, feePayer }: Asked,
    h: Uint8Array,
    { now, seconds, signal }: Life,
    payloadOf: (act: Uint8Array) => MadeAct["payload"],
  ) {
    if (seconds < LIVES)
      throw failed("bad-form", `a payment on Solana lives for about ${LIVES} seconds, and not for ${seconds}`);
    const [from, to] = [await tokenAccountOf(address, token), await tokenAccountOf(payTo, token)];
    const { blockhash: lifetime, decimals } = await account.facts({ token, seconds, signal });
    const pays = { from, to, mint: token, amount: BigInt(amount), decimals };
    const terms = { feePayer, signer: address, ...pays, lifetime, ...WORK };
    const { act, toSign } = buildAct(terms, h);
    return async () => {
      const bytes = encodeSignedAct(act, await account.sign(Uint8Array.from(toSign)));
      const { hash, act: said } = await readSignedAct(bytes, network);
      const isAsIs =
        hashesEqual(hash, h) && (Object.keys(terms) as (keyof typeof terms)[]).every((one) => said[one] === terms[one]);
      holdTo(isAsIs);
      return { payload: payloadOf(bytes), ...roughEnd({ now, seconds: LIVES }) };
    };
  }

  async function signText(text: string): Promise<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    const signature = await account.sign(Uint8Array.from(bytes));
    if (!(await isSignatureOver(bytes, address, signature)))
      throw failed("wrong-signer", `the text is not signed by the key of ${address}`);
    return signature;
  }

  const ledger: Ledger = {
    address,
    prover: { signText },
    x402: {
      isLeast: ({ amount }) => amount === "0",
      whyNot(requirement, h) {
        byX402.networkOf(requirement);
        if (requirement.extra?.["memo"] !== hashInPlace(h)) return NOT_H;
        return whyNot(askedByX402(requirement));
      },
      prepare: (requirement, h, life) => prepare(askedByX402(requirement), h, life, byX402.payloadFromSignedAct),
    },
    mpp: {
      method: byMpp.METHOD,
      network: (request) => byMpp.termsOf(request).network,
      agreesOnly: ({ request }) => byMpp.termsOf(request).amount === "0",
      whyNot: ({ request }, h) => (hashesEqual(byMpp.termsOf(request).hash, h) ? whyNot(askedByMpp(request)) : NOT_H),
      prepare: ({ request }, h, life) => prepare(askedByMpp(request), h, life, byMpp.payloadFromSignedAct),
    },
  };
  return (network) => {
    if (!isNetwork(network)) throw failed("bad-form", `this is no network of Solana: ${network}`);
    return ledger;
  };
}
