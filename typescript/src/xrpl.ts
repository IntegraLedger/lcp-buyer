// The XRP Ledger, by x402's `exact`. An act is the buyer's whole Payment, with H in its field InvoiceID. The seller's
// side sends it, and the buyer pays the ledger's fee. It uses up the account's next number, or a ticket's, and its
// end is a ledger's number and no time.
import { hashesEqual } from "@integraledger/lcp-core";
import { amountOf, networkOf, payloadFromSignedAct } from "@integraledger/lcp/pairings/x402-exact-xrpl";
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import {
  addressOf,
  buildAct,
  encodeSignedAct,
  isNetwork,
  isSignatureOver,
  readSignedAct,
} from "@integraledger/lcp/rails/xrpl";
import { isValidClassicAddress } from "ripple-address-codec";
import { failed } from "./errors.js";
import type { Account, Life } from "./ledger.js";
import { ledgersIn, roughEnd } from "./life.js";
import { FEE_NOT_SAID, PAYS_ITSELF, holdTo, isFeeOwn, whyNoAmount } from "./parts.js";
import { given, textIn } from "./values.js";

/** What an act needs that no offer says. `account_info` of any node gives the first two in one call. */
export interface XrplFacts {
  /** The account's next number, its `Sequence`; or a ticket's, where `byTicket` was asked for. */
  number: number;
  /** The number of the present ledger. */
  ledger: number;
  /** The ledger's fee, in drops, which this buyer pays beside the price. */
  fee: bigint;
}

export interface XrplAccount {
  /** The account, `r…`. */
  address: string;
  /** The key that signs, in the ledger's 33 bytes. */
  publicKey: Uint8Array;
  /**
   * Whether that is another key than the one the address is made of. Only the ledger can say whether the account lets
   * it sign.
   */
  isRegularKey?: boolean;
  facts(asked: { seconds: number; byTicket: boolean; signal: AbortSignal }): Promise<XrplFacts>;
  /** Signs these bytes: an ed25519 key as they stand, a secp256k1 key the first half of their SHA-512. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
}

const isSame = (one: unknown, other: unknown): boolean => JSON.stringify(one) === JSON.stringify(other);

/** An account on the XRP Ledger, as `ledgers` takes it for `xrpl:0`, or for the test network `xrpl:1`. */
export function xrpl(account: XrplAccount): Account {
  const { address, publicKey, isRegularKey = false } = account;
  if (!isValidClassicAddress(address)) throw failed("bad-form", `this is not an account of the XRP Ledger: ${address}`);
  if ((addressOf(publicKey) === address) === isRegularKey)
    throw failed(
      "wrong-signer",
      `the address ${address} is made of another key: say \`isRegularKey\` where it may sign`,
    );

  const whyNot = (requirement: PaymentRequirements): string | undefined => {
    const { asset, amount, payTo, extra } = requirement;
    networkOf(requirement);
    if (asset === "XRP") {
      const why = whyNoAmount(amount);
      if (why !== undefined) return why;
    } else {
      if (!isValidClassicAddress(textIn(extra?.["issuer"]) ?? "")) return "it does not say who issues its currency";
      if (!/^[0-9]+(\.[0-9]+)?$/.test(amount) || Number(amount) === 0)
        return `the amount is no number above 0: ${amount}`;
    }
    if (!isValidClassicAddress(payTo)) return `the account is not one of the XRP Ledger: ${payTo}`;
    if (payTo === address) return PAYS_ITSELF;
    if (!isFeeOwn(requirement)) return FEE_NOT_SAID;
    // The scheme's own `invoiceId` goes in the place that H has.
    return extra?.["invoiceId"] === undefined ? undefined : "it wants an invoice's name where H has to stand";
  };

  async function prepare(requirement: PaymentRequirements, h: Uint8Array, life: Life) {
    const { network, payTo: to, extra = {} } = requirement;
    const { seconds, signal } = life;
    const byTicket = extra["assetTransferMethod"] === "ticketSequence";
    const { number, ledger, fee } = await account.facts({ seconds, byTicket, signal });
    const amount = amountOf(requirement);
    const terms = {
      from: address,
      to,
      amount,
      fee,
      number,
      byTicket,
      publicKey,
      lastLedger: ledger + ledgersIn(seconds),
      // An issued currency can pass through others on its way. No more of it is given than is asked for.
      ...given({
        sendMax: typeof amount === "string" ? undefined : amount,
        destinationTag: extra["destinationTag"] as number | undefined,
      }),
    };
    const { act, toSign } = buildAct(terms, h);
    return async () => {
      const bytes = encodeSignedAct(act, await account.sign(Uint8Array.from(toSign)));
      const read = await readSignedAct(bytes, network);
      const { hash, signer, named, proved, act: said } = read;
      const isAsIs =
        hashesEqual(hash, h) &&
        [signer, named].join() === [address, to].join() &&
        (["fee", "number", "byTicket", "lastLedger", "destinationTag"] as const).every(
          (one) => said[one] === terms[one],
        ) &&
        isSame(said.amount, amount) &&
        isSame(said.sendMax, terms.sendMax);
      holdTo(isAsIs && proved !== isRegularKey);
      return { payload: payloadFromSignedAct(bytes), ...roughEnd(life) };
    };
  }

  async function signText(text: string): Promise<Uint8Array> {
    const bytes = new TextEncoder().encode(text);
    const signature = await account.sign(Uint8Array.from(bytes));
    if (!isSignatureOver(bytes, publicKey, signature))
      throw failed("wrong-signer", `the text is not signed by the key of ${address}`);
    return Uint8Array.of(...publicKey, ...signature);
  }

  return (network) => {
    if (!isNetwork(network)) throw failed("bad-form", `this is no network of the XRP Ledger: ${network}`);
    const isLeast = ({ asset, amount }: PaymentRequirements) => asset === "XRP" && amount === "1";
    return { address, prover: { signText }, x402: { whyNot, isLeast, prepare } };
  };
}
