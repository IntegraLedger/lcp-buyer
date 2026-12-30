// Whom a price is paid by, and how often. This is the one place that tells EVM networks from the other ledgers.
import { evm } from "./evm.js";
import type { Ledger, Ledgers } from "./ledger.js";
import type { Price, PurchaseRecord, Sent, Signer } from "./types.js";

/** The buyer's accounts: that of its `signer`, on every EVM network, and each other one by its network. */
export interface Payers {
  evm?: Ledger;
  others: ReadonlyMap<string, Ledger>;
}

/** The accounts of a buyer's settings. It throws where an account knows nothing of the network that it is given for. */
export const payersOf = ({ signer, ledgers = {} }: { signer?: Signer; ledgers?: Ledgers }): Payers => ({
  ...(signer && { evm: evm(signer) }),
  others: new Map(Object.entries(ledgers).map(([network, account]) => [network, account(network)])),
});

/**
 * Whether one H is signed once for this price. An EVM token takes each signer's H once by itself, so there another
 * signature is harmless. Every other ledger takes a second payment for the same H. It is asked of a ledger's price
 * alone, and never of a card's.
 */
const signsOnce = ({ network, method }: Price): boolean =>
  method === undefined ? !network?.startsWith("eip155:") : method !== "evm";

/** Whether something that was signed is an act that is all that is ever signed for its H. A card's payment is none. */
export const isOnce = ({ does, price }: Pick<Sent, "does" | "price">): boolean =>
  does !== "pays-by-card" && signsOnce(price);

/** The act that was signed for this H on such a ledger, by its place, or -1. */
export const placeOfOnce = ({ sent }: PurchaseRecord): number => sent.findIndex(isOnce);

/** The account that a ledger's price is paid from, or undefined where this buyer has none there. */
export function accountFor(price: Price, payers: Payers): Ledger | undefined {
  if (!signsOnce(price)) return payers.evm;
  const ledger = payers.others.get(price.network ?? "");
  const pays = price.method === undefined ? ledger?.x402 !== undefined : ledger?.mpp?.method === price.method;
  return pays ? ledger : undefined;
}

/** Why this buyer cannot sign for a price that can be paid on its ledger, or undefined where it can. */
export function whyNotBy(price: Price, payers: Payers): string | undefined {
  const account = accountFor(price, payers);
  if (account === undefined)
    return signsOnce(price)
      ? `this buyer has no setting in \`ledgers\` for ${price.network ?? price.method}`
      : "this buyer has no `signer`, which pays on Ethereum-type networks";
  return price.agreesOnly && account.prover === undefined
    ? `${account.address} can prove nothing by a signed text, so nothing could be paid under the agreement`
    : undefined;
}

/** A buyer that only reads: with it a price on an EVM network is held to all that a signer's would be. */
export const READER: Payers = payersOf({
  signer: {
    address: "0x0000000000000000000000000000000000000000",
    signTypedData: () => Promise.reject(new Error("this buyer only reads")),
  },
});

/** What reads a price by x402 on its network: the buyer's own part for it, or for EVM networks a reader's. */
export const x402PartFor = (price: Price, payers: Payers): Ledger["x402"] =>
  (accountFor(price, payers) ?? accountFor(price, READER))?.x402;

/** What reads a challenge of this method, in the same way. */
export const mppPartFor = (method: string, { others }: Payers): Ledger["mpp"] =>
  [...others.values(), READER.evm].find((ledger) => ledger?.mpp?.method === method)?.mpp;
