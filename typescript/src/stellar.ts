// Stellar, by x402's `exact`. An act is the buyer's authorization of one transfer, with H in a call under it that
// nobody makes. The seller's side sends it and pays the fee. Its end is a ledger's number and no time, so when that
// is can only be said about.
import { hashesEqual } from "@integraledger/lcp-core";
import { networkOf, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-stellar";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  H_PLACE,
  PASSPHRASES,
  buildAct,
  encodeSignedAct,
  isNetwork,
  isSignatureOver,
  readSignedAct,
} from "@integraledger/lcp/rails/stellar";
import { Asset, StrKey, buildAuthorizationEntryPreimage, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { failed } from "./errors.js";
import type { Account, Life } from "./ledger.js";
import { ledgersIn, roughEnd } from "./life.js";
import { PAYS_ITSELF, holdTo, whyNoAmount } from "./parts.js";
import { must } from "./values.js";

interface AnyAccount {
  /** Gives the number of the present ledger: `getLatestLedger` of any node says it. */
  facts(asked: { seconds: number; signal?: AbortSignal | undefined }): Promise<{ ledger: number }>;
}
/** An account with a key of its own, `G…`. */
export interface StellarKeyAccount extends AnyAccount {
  address: string;
  type?: undefined;
  /**
   * Signs the SHA-256 of these bytes, and gives the 64 bytes of the signature. A wallet's `signAuthEntry` takes them
   * in base64.
   */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
  /** Signs a text as this ledger's wallets do (SEP-53): the SHA-256 of `Stellar Signed Message:\n` and the text. */
  signText(text: string): Promise<Uint8Array>;
}
/**
 * An account that is a contract, `C…`. Its own code alone says whether a signature is good, and only its ledger asks
 * it.
 */
export interface StellarContractAccount extends AnyAccount {
  address: string;
  type: "smart";
  /**
   * Gives what the contract's code takes for a signature over the SHA-256 of these bytes: a value (`ScVal`), in the
   * ledger's encoding.
   */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

const random = (): bigint => must(crypto.getRandomValues(new BigInt64Array(1))[0], "random number");
type Json = xdr.JsonValue;

/** How long an authorization over a text is good, in seconds: a seller asks its ledger about it at once. */
const PROOF_LIVES = 300;

/**
 * What a contract authorizes over a text: a transfer of nothing to itself, by the ledger's own coin, with the text
 * where an act has H. Its code can be asked of a call alone. Nobody sends this one, and it would move nothing.
 */
function callOver(text: string, address: string, passphrase: string): Json {
  const coin = Asset.native().contractId(passphrase);
  const call = (name: string, args: Json[], under: Json[]): Json => ({
    function: { contract_fn: { contract_address: coin, function_name: name, args } },
    sub_invocations: under,
  });
  const own = { address };
  const said = call(H_PLACE.call, [nativeToScVal(text, { type: "string" }).toJson()], []);
  return call(H_PLACE.under, [own, own, { i128: "0" }], [said]);
}

/** An account on Stellar, as `ledgers` takes it for `stellar:pubnet` or `stellar:testnet`. */
export function stellar(account: StellarKeyAccount | StellarContractAccount): Account {
  const { address } = account;
  const isContract = StrKey.isValidContract(address);
  if (!isContract && !StrKey.isValidEd25519PublicKey(address))
    throw failed("bad-form", `this is not a Stellar account: ${address}`);
  if (isContract !== (account.type === "smart"))
    throw failed("wrong-type", 'an account that is a contract, and no other, says `type: "smart"`');

  const whyNot = (requirement: PaymentRequirements): string | undefined => {
    const { asset, payTo, amount } = requirement;
    networkOf(requirement);
    if (!StrKey.isValidContract(asset)) return `the asset is not named by its contract: ${asset}`;
    if (!StrKey.isValidContract(payTo) && !StrKey.isValidEd25519PublicKey(payTo))
      return `the account is not one of Stellar: ${payTo}`;
    if (payTo === address) return PAYS_ITSELF;
    return whyNoAmount(amount);
  };
  /** The last ledger that something can land in, which is so many seconds away by the ledger's habit. */
  const lastIn = async (seconds: number, signal?: AbortSignal): Promise<number> => {
    const { ledger } = await account.facts({ seconds, signal });
    return ledger + ledgersIn(seconds);
  };

  async function prepare(requirement: PaymentRequirements, h: Uint8Array, life: Life) {
    const { network, asset: contract, payTo: to } = requirement;
    const amount = BigInt(requirement.amount);
    const lastLedger = await lastIn(life.seconds, life.signal);
    const { act, toSign } = buildAct({ network, contract, from: address, to, amount, nonce: random(), lastLedger }, h);
    return async () => {
      const bytes = encodeSignedAct(act, Uint8Array.from(await account.sign(Uint8Array.from(toSign))));
      const read = await readSignedAct(bytes, network);
      const isAsIs =
        hashesEqual(read.hash, h) &&
        [read.signer, read.named, read.act.contract].join() === [address, to, contract].join() &&
        read.act.amount === amount &&
        read.act.lastLedger === lastLedger;
      holdTo(isAsIs && read.proved !== isContract);
      return { payload: payloadFromSignedAct(bytes), ...roughEnd(life) };
    };
  }
  async function signText(text: string, passphrase: string): Promise<Uint8Array> {
    if (account.type !== "smart") {
      const signature = Uint8Array.from(await account.signText(text));
      const message = hash(new TextEncoder().encode(`Stellar Signed Message:\n${text}`));
      if (!isSignatureOver(message, address, signature))
        throw failed("wrong-signer", `the text is not signed by the key of ${address} as this ledger's wallets do`);
      return signature;
    }
    const [nonce, last] = [random().toString(), await lastIn(PROOF_LIVES)];
    const entry = (signature: Json) =>
      xdr.SorobanAuthorizationEntry.fromJson({
        credentials: { address_v2: { address, nonce, signature_expiration_ledger: last, signature } },
        root_invocation: callOver(text, address, passphrase),
      });
    const toSign = Uint8Array.from(buildAuthorizationEntryPreimage(entry("void"), last, passphrase).toXdr());
    const signature = xdr.ScVal.fromXdr(await account.sign(toSign)).toJson();
    return Uint8Array.from(entry(signature).toXdr());
  }

  return (network) => {
    const passphrase = isNetwork(network) ? PASSPHRASES[network] : undefined;
    if (passphrase === undefined) throw failed("bad-form", `this is no network of Stellar: ${network}`);
    return {
      address,
      prover: { signText: (text) => signText(text, passphrase) },
      x402: { whyNot, isLeast: ({ amount }) => amount === "1", prepare },
    };
  };
}
