// A seller's 402, read in every protocol this package pays by, and the one way to pay that is taken from it.
import { mpp } from "./mpp.js";
import type { PaymentProtocol } from "./protocol.js";
import type { Option, Preference } from "./types.js";
import { x402 } from "./x402.js";

const PROTOCOLS: PaymentProtocol[] = [x402, mpp];

export function protocolNamed(name: string): PaymentProtocol {
  const found = PROTOCOLS.find((one) => one.name === name);
  if (found === undefined) throw new Error(`this version of the package does not pay by ${name}`);
  return found;
}

/**
 * The option a preference takes: of the networks and tokens it allows the most wanted first, and then the one it
 * chooses. An option that pays comes before one that only agrees.
 */
export function prefer(options: Option[], { networks, tokens, choose }: Preference): Option | undefined {
  const lower = tokens?.map((token) => token.toLowerCase());
  const place = (list: string[] | undefined, value: string) => (list === undefined ? 0 : list.indexOf(value));
  const allowed = options
    .map((option) => ({
      option,
      network: place(networks, option.network),
      token: place(lower, option.asset.toLowerCase()),
    }))
    .filter(({ network, token }) => network >= 0 && token >= 0)
    .sort(
      (a, b) => Number(a.option.agreesOnly) - Number(b.option.agreesOnly) || a.network - b.network || a.token - b.token,
    )
    .map(({ option }) => option);
  if (choose === undefined || allowed.length === 0) return allowed[0];
  return choose(allowed);
}

export type Offered =
  | { is: "no-agreement" }
  | { is: "broken"; reason: string }
  | { is: "cannot-pay"; reason: string }
  | { is: "offer"; protocol: PaymentProtocol; h: Uint8Array; legalContextUrl: string; offer: unknown; option: Option };

/** Reads a seller's request for payment, and takes the first way to pay that the preference allows. */
export function readOffered(response: Response, preference: Preference): Offered {
  const reasons: string[] = [];
  let broken: string | undefined;
  for (const protocol of PROTOCOLS) {
    const read = protocol.readOffer(response);
    if (read.is === "broken") broken ??= read.reason;
    if (read.is === "not-for-us") reasons.push(read.reason);
    if (read.is !== "offer") continue;
    const { usable, unusable } = protocol.options(read.offer);
    const option = prefer(usable, preference);
    if (option !== undefined) return { ...read, protocol, option };
    for (const { network, asset } of usable) reasons.push(`${asset} on ${network} is not what this agent uses`);
    reasons.push(...unusable);
  }
  if (reasons.length > 0) return { is: "cannot-pay", reason: reasons.join("; ") };
  return broken === undefined ? { is: "no-agreement" } : { is: "broken", reason: broken };
}
