// Tempo, by MPP's method `tempo`. An act is one `transferWithMemo` with H as its memo, in a transaction that the
// seller's side sends. It goes by the ledger's expiring mode, whose own rule is 300 seconds at the most.
import { hashesEqual } from "@integraledger/lcp-core";
import { METHOD, payloadFromSignedAct, termsOf } from "@integraledger/lcp/pairings/mpp-charge-tempo";
import { buildAct, encodeSignedAct, isNetwork, readSignedAct } from "@integraledger/lcp/rails/tempo";
import { bytesToHex, isAddress } from "viem";
import { failed } from "./errors.js";
import type { Account, AskedByMpp, Ledger, Life } from "./ledger.js";
import { endOf } from "./life.js";
import { PAYS_ITSELF, holdTo, whyNotWhole } from "./parts.js";
import type { Hex, Signer } from "./types.js";

/**
 * What an act needs that no offer says. The ledger's fee is `maxFeePerGas` times `gasLimit` at the most, divided by
 * 10^12, in the smallest unit of a token with six decimals.
 */
export interface TempoFacts {
  maxFeePerGas: bigint;
  /** 200000 is enough for a key's account, and 1200000 for one whose owners can be replaced. */
  gasLimit: bigint;
  /** The token that this buyer pays the fee in. It is asked for only where the seller's side does not pay it. */
  feeToken?: Hex;
}

/**
 * The account: a key's, or with `type: "smart"` one whose owners can be replaced, of which only the ledger can say
 * who signs.
 */
export interface TempoAccount extends Signer {
  /** `feePayer` says whether the seller's side pays the ledger's fee. */
  facts(asked: { seconds: number; feePayer: boolean; signal: AbortSignal }): Promise<TempoFacts>;
  /** Signs a hash as it stands: viem's `account.sign({ hash })`. */
  sign(hash: Hex): Promise<Hex>;
}

/**
 * The mode of a transaction that needs no number of the account's own, and lives for 300 seconds of the ledger's time
 * at the most.
 */
const EXPIRING = 2n ** 256n - 1n;
/** Ten seconds less, for a clock that is a little ahead: until it is near enough the ledger would refuse the act. */
const LONGEST = 290;

const isAccount = (value: string): boolean => isAddress(value, { strict: false });

/** An account on Tempo, as `ledgers` takes it for `eip155:4217`, or for the test network `eip155:42431`. */
export function tempo(account: TempoAccount): Account {
  const { address } = account;
  const isOwn = (other: string) => other.toLowerCase() === address.toLowerCase();
  if (!isAccount(address)) throw failed("bad-form", `this is not an account on Tempo: ${address}`);

  const whyNot = ({ request }: AskedByMpp, h: Uint8Array): string | undefined => {
    const { hash, amount, currency, recipient } = termsOf(request);
    if (!hashesEqual(hash, h)) return "its memo is not the H of the agreement";
    for (const [name, value] of Object.entries({ token: currency, account: recipient })) {
      if (!isAccount(value)) return `the ${name} is not an address: ${value}`;
    }
    return isOwn(recipient) ? PAYS_ITSELF : whyNotWhole(amount);
  };

  async function prepare({ request }: AskedByMpp, h: Uint8Array, { now, seconds: shown, signal }: Life) {
    const { network, currency, recipient: to, amount, feePayer } = termsOf(request);
    const seconds = Math.min(shown, LONGEST);
    const until = endOf({ now, seconds });
    const { maxFeePerGas, gasLimit, feeToken } = await account.facts({ seconds, feePayer, signal });
    if (!feePayer && feeToken === undefined)
      throw failed("wrong-type", "the seller does not pay the ledger's fee: `facts` has to name a `feeToken`");
    const terms = {
      chainId: BigInt(network.slice("eip155:".length)),
      token: currency,
      to,
      amount: BigInt(amount),
      maxFeePerGas,
      maxPriorityFeePerGas: 0n,
      gasLimit,
      accessList: [],
      nonceKey: EXPIRING,
      nonce: 0n,
      validBefore: BigInt(until.getTime() / 1000),
      validAfter: null,
      feeToken: feePayer ? null : (feeToken as Hex),
      feePayerSignature: feePayer ? ("requested" as const) : ("none" as const),
    };
    const { act, toSign } = buildAct(terms, h);
    return async () => {
      const bytes = encodeSignedAct(act, await account.sign(bytesToHex(toSign)));
      const { hash, signer, named, proved, act: read } = await readSignedAct(bytes, network);
      const isAsIs =
        hashesEqual(hash, h) &&
        named.toLowerCase() === to.toLowerCase() &&
        read.token.toLowerCase() === currency.toLowerCase() &&
        (read.feeToken ?? "").toLowerCase() === (terms.feeToken ?? "").toLowerCase() &&
        (["chainId", "amount", "maxFeePerGas", "gasLimit", "validBefore", "feePayerSignature"] as const).every(
          (name) => read[name] === terms[name],
        );
      holdTo(isAsIs);
      if (!isOwn(signer)) throw failed("wrong-signer", `the act is signed by ${signer}, and not by ${address}`);
      if (!proved && account.type !== "smart")
        throw failed(
          "wrong-signer",
          `only the ledger can say who signs for ${address}, which is not said to be "smart"`,
        );
      return { payload: payloadFromSignedAct(bytes), until };
    };
  }
  const ledger: Ledger = {
    address,
    prover: account,
    mpp: {
      method: METHOD,
      network: (request) => termsOf(request).network,
      agreesOnly: ({ request }) => termsOf(request).amount === "0",
      whyNot,
      prepare,
    },
  };
  return (network) => {
    if (!isNetwork(network)) throw failed("bad-form", `this is no network of Tempo: ${network}`);
    return ledger;
  };
}
