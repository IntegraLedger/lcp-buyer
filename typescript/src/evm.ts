// EVM networks, by both protocols, for the buyer's `signer`. An act is an EIP-3009 authorization whose nonce carries
// H: H itself by x402, and by MPP what is made from H and published words. The token takes each signer's nonce once,
// so a signer's H is paid at most once however often it is signed or sent. Every step that places H or reads it back
// is @integraledger/lcp's.
import { hashesEqual } from "@integraledger/lcp-core";
import * as byMpp from "@integraledger/lcp/pairings/mpp-charge-evm";
import * as byX402 from "@integraledger/lcp/pairings/x402-exact-evm";
import { buildAct, encodeSignedAct, readSignedAct, type Domain } from "@integraledger/lcp/rails/evm";
import { failed } from "./errors.js";
import type { AskedByMpp, Ledger, Life, MadeAct } from "./ledger.js";
import { endOf } from "./life.js";
import { whyNotWhole } from "./parts.js";
import type { Signer } from "./types.js";
import { textIn } from "./values.js";

/** Why these are no addresses, or undefined when each is one. */
const whyNoAddress = (named: Record<string, string>): string | undefined => {
  const wrong = Object.entries(named).find(([, value]) => !/^0x[0-9a-fA-F]{40}$/.test(value));
  return wrong && `the ${wrong[0]} is not an address: ${wrong[1]}`;
};

/**
 * By its id and its realm, which are made from H, a challenge asks for the price or for the agreement alone. Others
 * would not carry H.
 */
function roleOf({ request, challenge }: AskedByMpp, h: Uint8Array): byMpp.Role | undefined {
  const { network, currency } = byMpp.termsOf(request);
  return byMpp.ROLES.find((role) => {
    const { id, realm } = byMpp.challengeFor(h, role, network, currency);
    return id === challenge.id && realm === challenge.realm;
  });
}

interface Terms {
  domain: Domain;
  network: string;
  to: string;
  amount: string;
  nonce: Uint8Array;
}

/**
 * Signs an authorization, reads it back, and gives the signed act's bytes. A signature that is not the address's own
 * key's is an error, but for an account that is a contract: only its ledger can say whether that one is good.
 */
async function signAct(
  signer: Signer,
  { domain, network, to, amount, nonce }: Terms,
  until: Date,
): Promise<Uint8Array> {
  const { act, toSign } = buildAct(
    {
      domain,
      from: signer.address,
      to,
      value: BigInt(amount),
      validAfter: 0n,
      validBefore: BigInt(until.getTime() / 1000),
    },
    nonce,
  );
  const signed = encodeSignedAct(act, await signer.signTypedData(toSign));
  const { hash, proved } = await readSignedAct(signed, network);
  if (!hashesEqual(hash, nonce)) throw failed("disagree", "the signed payment does not carry H");
  if (!proved && signer.type !== "smart") {
    throw failed(
      "wrong-signer",
      `the signature is not made by the key of ${signer.address}, and its account is not said to be "smart"`,
    );
  }
  return signed;
}

/** The buyer's `signer`, as its account on every EVM network. */
export function evm(signer: Signer): Ledger {
  // Nothing is asked of the ledger, so there is nothing to prepare.
  const prepared = (terms: Terms, life: Life, payloadOf: (act: Uint8Array) => MadeAct["payload"]) => {
    const until = endOf(life);
    return Promise.resolve(async () => ({ payload: payloadOf(await signAct(signer, terms, until)), until }));
  };
  return {
    address: signer.address,
    prover: signer,
    x402: {
      isLeast: ({ amount }) => amount === "0",
      whyNot(requirement) {
        const { asset, payTo, extra } = requirement;
        byX402.domainOf(requirement);
        const contract = extra?.["verifyingContract"];
        if (contract !== undefined && textIn(contract)?.toLowerCase() !== asset.toLowerCase())
          return "it asks for a signature for a contract other than the token";
        return whyNotWhole(requirement.amount) ?? whyNoAddress({ token: asset, account: payTo });
      },
      prepare(requirement, h, life) {
        const { network, payTo: to, amount } = requirement;
        const terms = { domain: byX402.domainOf(requirement), network, to, amount, nonce: h };
        return prepared(terms, life, (act) => ({ ...byX402.payloadFromSignedAct(act, requirement) }));
      },
    },
    mpp: {
      method: byMpp.METHOD,
      network: (request) => byMpp.termsOf(request).network,
      agreesOnly: (asked, h) => roleOf(asked, h) === "agreement",
      whyNot(asked, h) {
        const { amount, currency, recipient } = byMpp.termsOf(asked.request);
        const role = roleOf(asked, h);
        const why = whyNotWhole(amount) ?? whyNoAddress({ token: currency, account: recipient });
        if (why !== undefined) return why;
        if (role === undefined) return "its id and realm are not made from H, so a payment would not carry H";
        return role === "agreement" && amount !== "0"
          ? "it is called an agreement alone, and asks for money"
          : undefined;
      },
      prepare(asked, h, life) {
        const { request } = asked;
        const { network, currency, recipient: to, amount } = byMpp.termsOf(request);
        const role = roleOf(asked, h) ?? "charge";
        const nonce = byMpp.nonceFor(h, role, network, currency);
        const terms = { domain: byMpp.domainOf(request), network, to, amount, nonce };
        return prepared(terms, life, (act) => byMpp.payloadFromSignedAct(act, request));
      },
    },
  };
}
