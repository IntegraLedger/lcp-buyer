// What this package asks of a ledger. Each has a part that knows it, made by a function of its own and loaded by
// whoever uses it. EVM networks have one too (evm.ts), for the buyer's `signer`. The flow knows no ledger but by
// this.
//
// An act is what a buyer signs on a ledger. It carries H, and pays a price or makes the agreement alone. A part makes
// one for a seller's request, and holds it, once signed, to all that was asked for: H, the payee, the amount and the
// token. It asks for nothing that the request does not say but by the developer's own functions.
import type { PaymentRequirements } from "@integraledger/lcp/protocols/x402";
import type { Challenge } from "@integraledger/lcp/protocols/mpp";
import type { Json, Signer } from "./types.js";

/** Signs a text, on a ledger whose wallets do. It gives the bytes that a seller is sent. */
export interface TextSigner {
  signText(text: string): Promise<Uint8Array>;
}
/** Whoever proves that the account's key is held: by typed data, or by a text. */
export type Prover = Pick<Signer, "signTypedData"> | TextSigner;

export interface Life {
  /** The present time in milliseconds. */
  now: number;
  /**
   * For how many seconds the act is to be usable, and no longer. A ledger that goes by no clock has a part that aims
   * at this by the ledger's habit, and says an end with room.
   */
  seconds: number;
  /** Ends with the call. Give it to whatever is asked over a network. */
  signal: AbortSignal;
}

/** A signed act, held to what was asked for. */
export interface MadeAct {
  /** What presents it, as the payment protocol has it. */
  payload: Json;
  /** When it can be used no longer. */
  until: Date;
  /** The ledger goes by no clock, so nobody can say that end but about. */
  untilIsEstimated?: boolean;
}

/** How a ledger is paid by one payment protocol, whose request is an `Asked`. */
export interface Payments<Asked> {
  /** Why an act with this H cannot be made for the request, or undefined when one can. What it throws says why too. */
  whyNot(asked: Asked, h: Uint8Array): string | undefined;
  /**
   * Learns what the act needs and builds it. What it gives signs that act: the signer is asked for nothing before it
   * is called.
   */
  prepare(asked: Asked, h: Uint8Array, life: Life): Promise<() => Promise<MadeAct>>;
}

/** What a challenge of MPP asks for: its request, decoded, and the challenge itself. */
export interface AskedByMpp {
  request: Json;
  challenge: Challenge;
}

/** One network of a ledger, and the buyer's account on it. */
export interface Ledger {
  /** The account, as the ledger names it. */
  address: string;
  /**
   * Absent where the account's key can prove nothing. Then it is offered no agreement alone, for a payment is put
   * under one by a proof.
   */
  prover?: Prover;
  /**
   * `isLeast` says whether a request asks for no more than the least that the ledger moves, as an agreement alone
   * does.
   */
  x402?: Payments<PaymentRequirements> & { isLeast(requirement: PaymentRequirements): boolean };
  /** `method` is MPP's name for it. A request says its `network`, and whether it asks for the agreement alone. */
  mpp?: Payments<AskedByMpp> & {
    method: string;
    network(request: Json): string;
    agreesOnly(asked: AskedByMpp, h: Uint8Array): boolean;
  };
}
/**
 * An account, which is told the network that it is on: the name that it has in `ledgers`. It throws for one that is
 * none of its own.
 */
export type Account = (network: string) => Ledger;
/** The buyer's accounts, by the CAIP-2 names of their networks. */
export type Ledgers = Readonly<Record<string, Account>>;
