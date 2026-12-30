// Algorand, by x402's `exact`. An act is one transfer of an asset, with H as its lease. The seller's side pays the
// ledger's fee for both where its offer names who does, and otherwise the buyer. Its end is a round and no time.
import { decodeBase64, hashesEqual } from "@integraledger/lcp-core";
import { networkOf, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-algorand";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  networkOf as networkWith,
  buildAct,
  encodeSignedAct,
  isAddress,
  isSignatureOver,
  readSignedAct,
  type SaltedKey,
} from "@integraledger/lcp/rails/algorand";
import { failed } from "./errors.js";
import type { Account, Life } from "./ledger.js";
import { ledgersIn, roughEnd } from "./life.js";
import { PAYS_ITSELF, PAYS_ITS_FEE, holdTo, whyNoAmount } from "./parts.js";
import { textIn } from "./values.js";

export type { SaltedKey } from "@integraledger/lcp/rails/algorand";

export interface AlgorandAccount {
  address: string;
  /** The account whose key signs, where this one lets another's (rekeying). Only the ledger can say whether it does. */
  signedBy?: string;
  /** The key, where it is a salted one, such as Falcon's. Only the ledger can say whether it signed. */
  saltedKey?: SaltedKey;
  /**
   * Gives the present round, and the ledger's least fee for one transaction, in millionths of an Algo. Any node says
   * both, as `last-round` and `min-fee` of `/v2/transactions/params`.
   */
  facts(asked: { seconds: number; signal: AbortSignal }): Promise<{ round: number; fee: bigint }>;
  /** Signs these bytes as they stand, and gives the signature's bytes. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

/** The hashes of the first blocks of the ledger's two public networks. An offer names a network by the start of one. */
const FIRST_BLOCKS = [
  "wGHE2Pwdvd7S12BL5FaOP20EGYesN73ktiC1qzkkit8=",
  "SGO1GKSzyE7IEPItTxCByw9x8FmnrCDexi9/cOUJOiI=",
].map((hash) => new Uint8Array(decodeBase64(hash)));
/** A round takes a little less than three seconds, as a habit. */
const SECONDS_A_ROUND = 3;
/** The ledger's own rule: no more rounds than this between the first and the last. */
const MOST_ROUNDS = 1000;
/** A salted key's signature is long, and the ledger asks two fees more for it. */
const FEES_FOR_SALTED = 2n;

/** An account on Algorand, as `ledgers` takes it for the CAIP-2 name of one of its public networks. */
export function algorand(account: AlgorandAccount): Account {
  const { address, signedBy, saltedKey } = account;
  for (const one of [address, signedBy ?? address])
    if (!isAddress(one)) throw failed("bad-form", `this is not an account of Algorand: ${one}`);

  const whyNot = (requirement: PaymentRequirements): string | undefined => {
    const { asset, amount, payTo, extra } = requirement;
    networkOf(requirement);
    const feePayer = extra?.["feePayer"];
    if (!/^[1-9][0-9]*$/.test(asset)) return `the asset is not named by its number: ${asset}`;
    if (!isAddress(payTo)) return `the account is not one of Algorand: ${payTo}`;
    if (payTo === address) return PAYS_ITSELF;
    if (feePayer !== undefined && !isAddress(textIn(feePayer) ?? ""))
      return "it does not say who pays the ledger's fee";
    if (feePayer === address) return PAYS_ITS_FEE;
    return whyNoAmount(amount);
  };

  async function prepare(requirement: PaymentRequirements, h: Uint8Array, life: Life, genesisHash: Uint8Array) {
    const { network, payTo: to, asset, extra } = requirement;
    const amount = BigInt(requirement.amount);
    const feePayer = textIn(extra?.["feePayer"]);
    const { round, fee: least } = await account.facts({ seconds: life.seconds, signal: life.signal });
    const own = least * (1n + (saltedKey === undefined ? 0n : FEES_FOR_SALTED));
    const terms = {
      genesisHash,
      from: address,
      to,
      asset,
      amount,
      firstRound: round,
      lastRound: round + Math.min(ledgersIn(life.seconds, SECONDS_A_ROUND), MOST_ROUNDS),
      // Who pays the fee pays for the transaction that says so too.
      ...(feePayer === undefined ? { fee: own } : { fee: 0n, feePayer: { address: feePayer, fee: own + least } }),
    };
    const { act, toSign } = buildAct(terms, h);
    return async () => {
      const signature = await account.sign(Uint8Array.from(toSign));
      const bytes = encodeSignedAct(act, saltedKey === undefined ? signature : { ...saltedKey, signature }, signedBy);
      const { hash, signer, named, proved, act: said } = await readSignedAct(bytes, network);
      const isAsIs =
        hashesEqual(hash, h) &&
        [signer, named].join() === [address, to].join() &&
        (["asset", "amount", "firstRound", "lastRound", "fee"] as const).every((one) => said[one] === terms[one]) &&
        said.feePayer?.address === feePayer &&
        said.feePayer?.fee === (feePayer === undefined ? undefined : own + least);
      holdTo(isAsIs && proved === (signedBy === undefined && saltedKey === undefined));
      return { payload: payloadFromSignedAct(bytes), ...roughEnd(life) };
    };
  }

  async function signText(text: string): Promise<Uint8Array> {
    const message = new TextEncoder().encode(`MX${text}`);
    const signature = await account.sign(Uint8Array.from(message));
    if (!isSignatureOver(message, signedBy ?? address, signature))
      throw failed("wrong-signer", `the text is not signed by the key of ${signedBy ?? address}`);
    return signature;
  }

  return (network) => {
    const genesisHash = FIRST_BLOCKS.find((hash) => networkWith(hash) === network);
    if (genesisHash === undefined) throw failed("bad-form", `this is no public network of Algorand: ${network}`);
    return {
      address,
      // Nobody but the ledger can say whether a salted key signed, and it reads no text.
      ...(saltedKey === undefined && { prover: { signText } }),
      x402: {
        whyNot,
        isLeast: ({ amount }) => amount === "1",
        prepare: (requirement, h, life) => prepare(requirement, h, life, genesisHash),
      },
    };
  };
}
