// Cardano, by x402's `exact` and its transfer to an address. An act is the buyer's whole transaction, with H in the
// message beside it: it spends outputs that the account holds, pays the price from them, pays the ledger's fee, and
// gives the rest back. The seller's side sends it. It ends at a slot, which is a second of the clock.
import { hashesEqual } from "@integraledger/lcp-core";
import { networkOf, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-cardano";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  COIN,
  NETWORKS,
  buildAct,
  decodeSignedAct,
  encodeSignedAct,
  isNetwork,
  isToken,
  readAddress,
  readSignedAct,
  type Holds,
  type Terms,
} from "@integraledger/lcp/rails/cardano";
import { signedAsText } from "./cose.js";
import { failed } from "./errors.js";
import type { Account, Life } from "./ledger.js";
import { endOf } from "./life.js";
import { FEE_NOT_SAID, PAYS_ITSELF, holdTo, isFeeOwn, whyNoAmount } from "./parts.js";
import { isObject } from "./values.js";

export type { Holds } from "@integraledger/lcp/rails/cardano";

/** An output that nobody has spent yet. */
export interface Unspent {
  /** `<the transaction's id>#<the output's place in it>`. */
  id: string;
  /** What it holds, by the asset's name: `lovelace`, and a token as `<policy>.<name>` in small hex digits. */
  holds: Holds;
}

/** What an act needs that no offer says. Any indexer of the network gives it. */
export interface CardanoFacts {
  /**
   * The outputs of `address` that may be spent. Leave out one that holds a script or a datum, and one that a payment
   * still on its way spends: of two payments that spend one output, only one can land.
   */
  unspent: Unspent[];
  /** The ledger's own numbers, which its network can vote to change, in lovelace. */
  rates: {
    /** The least fee of any transaction: `min_fee_b`. */
    fee: bigint;
    /** What each of its bytes costs beside that: `min_fee_a`. */
    feePerByte: bigint;
    /** How much coin an output has to hold for each of its own bytes: `coins_per_utxo_size`. */
    coinPerByte: bigint;
  };
}

export interface CardanoAccount {
  /** The account, `addr1…`: one that a key holds, and no script. */
  address: string;
  /** That key's 32 bytes. */
  publicKey: Uint8Array;
  facts(asked: { seconds: number; signal: AbortSignal }): Promise<CardanoFacts>;
  /** Signs these bytes as they stand, and gives the signature's 64 bytes. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

/** The second at which each network would have had its slot 0, had every slot of it taken one second as they do now. */
const BEGAN: Readonly<Record<string, number>> = {
  "cardano:mainnet": 1_591_566_291,
  "cardano:preprod": 1_655_683_200,
  "cardano:preview": 1_666_656_000,
};
/** How much later its end is told, in seconds: a block from before the end can be seen after it. x402 waits as long. */
const ROOM = 120;
/** What the ledger counts for an output beside the output's own bytes. */
const OUTPUT = 160n;
/** No agreement alone asks for more. The least that an output holds is a little under one ADA. */
const ONE_ADA = 1_000_000n;

type Paid = Terms["outputs"][number];

/** Whether these are facts, each amount of them a `bigint`: what is worked out here goes by them. */
const isWhole = ({ unspent, rates }: CardanoFacts): boolean => {
  const areAmounts = (values: unknown[]) => values.every((one) => typeof one === "bigint" && one >= 0n);
  return (
    Array.isArray(unspent) &&
    unspent.every(({ id, holds }) => typeof id === "string" && isObject(holds) && areAmounts(Object.values(holds))) &&
    isObject(rates) &&
    areAmounts([rates.fee, rates.feePerByte, rates.coinPerByte])
  );
};

const sumOf = (asset: string, outputs: readonly Unspent[]): bigint =>
  outputs.reduce((sum, { holds }) => sum + (holds[asset] ?? 0n), 0n);

/**
 * The outputs to spend for these needs. Few are taken, so for each asset the largest come first, and before them those
 * that hold no token that is not needed: the change would have to carry it.
 */
function chosen(unspent: readonly Unspent[], needs: Holds): Unspent[] {
  const more = ({ holds }: Unspent) => Object.keys(holds).filter((asset) => !(asset in needs)).length;
  const spent: Unspent[] = [];
  // The token first: the outputs that hold it hold coin too.
  for (const [asset, need] of Object.entries(needs).reverse()) {
    const left = unspent
      .filter((one) => !spent.includes(one) && (one.holds[asset] ?? 0n) > 0n)
      .sort((a, b) => more(a) - more(b) || (sumOf(asset, [a]) > sumOf(asset, [b]) ? -1 : 1));
    while (sumOf(asset, spent) < need) {
      const next = left.shift();
      if (next === undefined)
        throw failed("disagree", `the account's unspent outputs do not hold the ${need} of ${asset} that this takes`);
      spent.push(next);
    }
  }
  return spent;
}

const isSameOutput = (one: Paid, other?: Paid): boolean =>
  one.address === other?.address &&
  Object.keys(one.holds).length === Object.keys(other.holds).length &&
  Object.entries(one.holds).every(([asset, amount]) => other.holds[asset] === amount);

interface Asked {
  address: string;
  publicKey: Uint8Array;
  to: string;
  asset: string;
  amount: bigint;
  validUntil: bigint;
}

/**
 * The transaction that pays. How much its fee is and how much coin its outputs have to hold follow from its size, and
 * its size from them. So it is made again with what the one before came to, until that is enough.
 */
function composed({ unspent, rates }: CardanoFacts, asked: Asked, h: Uint8Array) {
  const { address, publicKey, to, asset, amount, validUntil } = asked;
  let [fee, beside, kept] = [rates.fee, 0n, 0n];
  for (;;) {
    const pays: Holds = asset === COIN ? { [COIN]: amount } : { [COIN]: beside, [asset]: amount };
    const spent = chosen(unspent, { ...pays, [COIN]: (pays[COIN] ?? 0n) + fee + kept });
    const change: Holds = {};
    for (const one of new Set(spent.flatMap(({ holds }) => Object.keys(holds)))) {
      const left = sumOf(one, spent) - (pays[one] ?? 0n) - (one === COIN ? fee : 0n);
      if (left > 0n || one === COIN) change[one] = left;
    }
    const outputs = [
      { address: to, holds: pays },
      { address, holds: change },
    ];
    const terms = { inputs: spent.map(({ id }) => id), outputs, fee, validUntil };
    const { act, toSign } = buildAct(terms, h);
    // As large as it is once it is signed.
    const said = decodeSignedAct(encodeSignedAct(act, [{ key: publicKey, signature: new Uint8Array(64) }]));
    const least = rates.fee + rates.feePerByte * BigInt(said.size);
    const [paid = 0n, left = 0n] = said.outputs.map(({ size }) => (OUTPUT + BigInt(size)) * rates.coinPerByte);
    if (asset === COIN && amount < paid)
      throw failed("disagree", `this ledger moves no less than ${paid} lovelace, and the price is ${amount}`);
    if (fee >= least && (asset === COIN || beside >= paid) && kept >= left) return { terms, act, toSign };
    [fee, beside, kept] = [most(fee, least), most(beside, paid), most(kept, left)];
  }
}
const most = (one: bigint, other: bigint): bigint => (one > other ? one : other);

/** An account on Cardano, as `ledgers` takes it for `cardano:mainnet`, `cardano:preprod` or `cardano:preview`. */
export function cardano(account: CardanoAccount): Account {
  const { address, publicKey } = account;
  const own = readAddress(address);
  if (own.payment.by !== "key") throw failed("bad-form", `a script holds this account, and no key: ${address}`);

  const whyNot = (requirement: PaymentRequirements): string | undefined => {
    const { asset, amount, payTo } = requirement;
    const { payment, network } = readAddress(payTo);
    if (network !== NETWORKS[networkOf(requirement)]) return `the account is one of another network: ${payTo}`;
    if (payment.hash === own.payment.hash) return PAYS_ITSELF;
    if (asset !== COIN && !isToken(asset)) return `the asset is neither lovelace nor a token's name: ${asset}`;
    if (!isFeeOwn(requirement)) return FEE_NOT_SAID;
    return whyNoAmount(amount);
  };

  async function prepare(requirement: PaymentRequirements, h: Uint8Array, life: Life) {
    const { network, payTo: to, asset } = requirement;
    const amount = BigInt(requirement.amount);
    const facts = await account.facts({ seconds: life.seconds, signal: life.signal });
    if (!isWhole(facts)) throw failed("wrong-type", "`facts` gave no `unspent` and `rates` in their form");
    const end = endOf(life).getTime() / 1000;
    const validUntil = BigInt(end - (BEGAN[network] ?? 0));
    const { terms, act, toSign } = composed(facts, { address, publicKey, to, asset, amount, validUntil }, h);
    return async () => {
      const signature = await account.sign(Uint8Array.from(toSign));
      const bytes = encodeSignedAct(act, [{ key: publicKey, signature }]);
      const { hash, signers, act: said } = await readSignedAct(bytes, network);
      const isAsIs =
        hashesEqual(hash, h) &&
        said.fee === terms.fee &&
        said.validUntil === validUntil &&
        said.inputs.join() === terms.inputs.join() &&
        said.outputs.length === terms.outputs.length &&
        terms.outputs.every((one, i) => isSameOutput(one, said.outputs[i]));
      holdTo(isAsIs);
      if (signers.join() !== own.payment.hash)
        throw failed("wrong-signer", `the address ${address} is made of another key than \`publicKey\``);
      return {
        payload: payloadFromSignedAct(bytes),
        until: new Date((end + ROOM) * 1000),
        untilIsEstimated: true,
      };
    };
  }

  const isLeast = ({ asset, amount }: PaymentRequirements) => asset === COIN && BigInt(amount) <= ONE_ADA;
  const signText = (text: string) => signedAsText(text, own.bytes, publicKey, (bytes) => account.sign(bytes));

  return (network) => {
    if (!isNetwork(network)) throw failed("bad-form", `this is no network of Cardano: ${network}`);
    if (own.network !== NETWORKS[network]) throw failed("bad-form", `this is not an account of ${network}: ${address}`);
    return { address, prover: { signText }, x402: { whyNot, isLeast, prepare } };
  };
}
