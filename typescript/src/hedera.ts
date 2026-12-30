// Hedera, by x402's `exact`. An act is one transfer with H in its memo. The buyer signs it for each of a few nodes,
// and the seller's side pays the ledger's fee. Its end is a time, and the ledger's own rule is 180 seconds at the
// most.
import { hashesEqual } from "@integraledger/lcp-core";
import { networkOf, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-hedera";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  HBAR,
  buildAct,
  encodeSignedAct,
  isActSignedBy,
  isEntityId,
  isNetwork,
  isSignedBy,
  readSignedAct,
  type Key,
  type Signature,
} from "@integraledger/lcp/rails/hedera";
import { proto } from "@hiero-ledger/proto";
import { failed } from "./errors.js";
import type { Account, Ledger, Life } from "./ledger.js";
import { PAYS_ITSELF, PAYS_ITS_FEE, holdTo, whyNoAmount } from "./parts.js";
import { textIn } from "./values.js";

export type { Key, Signature } from "@integraledger/lcp/rails/hedera";

/** What an act needs that no offer says. */
export interface HederaFacts {
  /**
   * The nodes that can be given the act, such as `0.0.3`. Each makes the payment's header some 450 characters longer.
   */
  nodes: string[];
  /** The highest fee for the ledger that is agreed to, in tinybars. The seller's side pays it. */
  maxFee: bigint;
}

export interface HederaAccount {
  /** The account, such as `0.0.5005`. */
  address: string;
  /**
   * The account's key. The ledger has it, and an act does not show it, so the package holds each act against this one
   * before it is sent. `unknown`: nobody has shown that a signature is the account's own until its ledger takes it.
   */
  key: Key | "unknown";
  facts(asked: { seconds: number; signal: AbortSignal }): Promise<HederaFacts>;
  /**
   * Signs each body by itself: an ed25519 key its bytes as they stand, an ECDSA key their keccak-256. One list for
   * each body.
   */
  sign(bodies: Uint8Array[]): Promise<Signature[][]>;
  /**
   * Signs a text as this ledger's wallets do (HIP-820): `\x19Hedera Signed Message:\n`, its length and the text, as
   * `sign` does a body.
   */
  signText(text: string): Promise<Signature[]>;
}

/** The longest that the ledger takes an act for, in seconds. */
const LONGEST = 180;
/**
 * An act begins so many seconds ago: the ledger refuses one whose beginning is still to come, by its clock and not by
 * this one.
 */
const AGO = 10;

const messageFor = (text: string): Uint8Array => {
  const bytes = new TextEncoder().encode(text);
  const before = new TextEncoder().encode(`\x19Hedera Signed Message:\n${bytes.length}`);
  return Uint8Array.of(...before, ...bytes);
};

/** The ledger's own encoding of a list of signatures, as a wallet gives it. */
const writeMap = (signatures: Signature[]): Uint8Array =>
  Uint8Array.from(
    proto.SignatureMap.encode({
      sigPair: signatures.map(({ kind, publicKey, signature }) => ({
        pubKeyPrefix: publicKey,
        ...(kind === "ed25519" ? { ed25519: signature } : { ECDSASecp256k1: signature }),
      })),
    }).finish(),
  );

/**
 * An account on Hedera, as `ledgers` takes it for `hedera:mainnet` or `hedera:testnet`. Use a key of its own on each
 * network.
 */
export function hedera(account: HederaAccount): Account {
  const { address, key } = account;
  if (!isEntityId(address)) throw failed("bad-form", `this is not a Hedera account: ${address}`);
  if ((key as unknown) === undefined)
    throw failed("wrong-type", 'say the account\'s `key`, or "unknown" where you cannot');

  const whyNot = (requirement: PaymentRequirements): string | undefined => {
    const { asset, payTo, amount, extra } = requirement;
    networkOf(requirement);
    const feePayer = textIn(extra?.["feePayer"]);
    if (asset !== HBAR && !isEntityId(asset)) return `the asset is not named as Hedera names one: ${asset}`;
    for (const [name, value] of Object.entries({ account: payTo, "fee's payer": feePayer ?? "" })) {
      if (!isEntityId(value)) return `the ${name} is not named as Hedera names one: ${value}`;
    }
    if (feePayer === address) return PAYS_ITS_FEE;
    if (payTo === address) return PAYS_ITSELF;
    return whyNoAmount(amount);
  };

  async function prepare(requirement: PaymentRequirements, h: Uint8Array, { now, seconds, signal }: Life) {
    const { nodes, maxFee } = await account.facts({ seconds, signal });
    const start = Math.floor(now / 1000) - AGO;
    const life = Math.min(seconds + AGO, LONGEST);
    const [random] = crypto.getRandomValues(new Uint32Array(1));
    const { asset, payTo: to, amount, extra } = requirement;
    const terms = {
      nodes,
      maxFee,
      asset,
      to,
      amount: BigInt(amount),
      from: address,
      feePayer: extra?.["feePayer"] as string,
      validStart: { seconds: BigInt(start), nanos: (random as number) % 1_000_000_000 },
      validDuration: BigInt(life),
    };
    const { act, toSign } = buildAct(terms, h);
    return async () => {
      const bytes = encodeSignedAct(act, await account.sign(toSign.map((body) => Uint8Array.from(body))));
      const read = await readSignedAct(bytes, requirement.network);
      const { act: said } = read;
      const isAsIs =
        hashesEqual(read.hash, h) &&
        [read.signer, read.named].join() === [address, to].join() &&
        said.validStart.seconds === terms.validStart.seconds &&
        said.validStart.nanos === terms.validStart.nanos &&
        (["asset", "amount", "feePayer", "maxFee", "validDuration"] as const).every(
          (name) => said[name] === terms[name],
        );
      holdTo(isAsIs);
      if (key !== "unknown" && !isActSignedBy(bytes, key))
        throw failed("wrong-signer", `the act is not signed by the key of ${address}, or not by that alone`);
      return { payload: payloadFromSignedAct(bytes), until: new Date((start + life) * 1000) };
    };
  }

  const signed = async (text: string): Promise<Uint8Array> => {
    const signatures = await account.signText(text);
    const message = messageFor(text);
    const isGood =
      key === "unknown"
        ? signatures.length > 0 && signatures.every((one) => isSignedBy(one, message, [one]))
        : isSignedBy(key, message, signatures);
    if (!isGood)
      throw failed("wrong-signer", `the text is not signed by the key of ${address} as this ledger's wallets do`);
    return writeMap(signatures);
  };
  const ledger: Ledger = {
    address,
    prover: { signText: signed },
    x402: { whyNot, isLeast: ({ amount }) => amount === "1", prepare },
  };
  return (network) => {
    if (!isNetwork(network)) throw failed("bad-form", `this is no network of Hedera: ${network}`);
    return ledger;
  };
}
