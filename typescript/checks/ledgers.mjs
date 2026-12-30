// The ledgers that the stand-in seller is paid on beside EVM's, by the name that `on` has. Of each: what the seller asks for there, a
// buyer's account and its setting, and how the seller reads an act and a signed text. The keys, the acts and the signatures are real,
// and no ledger is asked: what has landed is the seller's own list.
import { ed25519 } from "@noble/curves/ed25519";
import { secp256k1 } from "@noble/curves/secp256k1";
import { blake2b } from "@noble/hashes/blake2";
import { sha512_256 } from "@noble/hashes/sha2";
import { keccak_256 } from "@noble/hashes/sha3";
import { writeHashHex } from "@integraledger/lcp-core";
import { algorand } from "@integraledger/lcp-buyer/algorand";
import { cardano } from "@integraledger/lcp-buyer/cardano";
import { hedera } from "@integraledger/lcp-buyer/hedera";
import { solana } from "@integraledger/lcp-buyer/solana";
import { stellar } from "@integraledger/lcp-buyer/stellar";
import { tempo } from "@integraledger/lcp-buyer/tempo";
import { xrpl } from "@integraledger/lcp-buyer/xrpl";
import { signedActFromPayload as xrplActFrom } from "@integraledger/lcp/pairings/x402-exact-xrpl";
import { signedActFromPayload as cardanoActFrom } from "@integraledger/lcp/pairings/x402-exact-cardano";
import * as onSolanaByMpp from "@integraledger/lcp/pairings/mpp-charge-solana";
import * as onTempo from "@integraledger/lcp/pairings/mpp-charge-tempo";
import { signedActFromPayload as algorandActFrom } from "@integraledger/lcp/pairings/x402-exact-algorand";
import { signedActFromPayload } from "@integraledger/lcp/pairings/x402-exact-hedera";
import * as onSolanaByX402 from "@integraledger/lcp/pairings/x402-exact-solana";
import { signedActFromPayload as stellarActFrom } from "@integraledger/lcp/pairings/x402-exact-stellar";
import {
  addressOf as algorandAddress,
  isSignatureOver as isAlgorandSignature,
  readSignedAct as readAlgorandAct,
} from "@integraledger/lcp/rails/algorand";
import { readSignedAct as readCardanoAct, writeAddress } from "@integraledger/lcp/rails/cardano";
import { isActSignedBy, isSignedBy, readSignatureMap, readSignedAct } from "@integraledger/lcp/rails/hedera";
import {
  isSignatureOver as isSolanaSignature,
  readSignedAct as readSolanaAct,
  tokenAccountOf,
} from "@integraledger/lcp/rails/solana";
import { isSignatureOver, readSignedAct as readStellarAct } from "@integraledger/lcp/rails/stellar";
import { isSignatureOver as isXrplSignature, readSignedAct as readXrplAct } from "@integraledger/lcp/rails/xrpl";
import { readSignedAct as readTempoAct } from "@integraledger/lcp/rails/tempo";
import { getAddressDecoder } from "@solana/kit";
import { Keypair, StrKey, hash, nativeToScVal, xdr } from "@stellar/stellar-sdk/base";
import { bytesToHex, hashTypedData, hexToBytes, keccak256, recoverMessageAddress } from "viem";
import * as keypairs from "ripple-keypairs";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { Account } from "viem/tempo";
import { COIN, LEDGER, METHOD, readAct, standIn } from "./ledger.mjs";

const hexOf = (bytes) => bytesToHex(Uint8Array.from(bytes)).slice(2);
/**
 * A setting whose functions are counted in `asked`. `before` is awaited before each, with its name: `facts`, `act` or `text`. It can
 * wait or throw. `alter` can change what `facts` gives.
 */
const watched = ({ before = () => {}, alter = (own) => own }, asked) => ({
  facts: async (give, life) => (asked.facts++, await before("facts"), alter(await give(), life)),
  as: async (what, sign) => (asked[what]++, await before(what), sign()),
});

const standin = {
  ...{ network: LEDGER, asset: COIN, payTo: "the-shop", extra: {}, protocols: ["x402", "mpp"], method: METHOD },
  // Whether the end of its acts is an estimate: here it can be either.
  ends: [false, true],
  nonsense: () => ({ fee: "a lot" }),
  open(own, asked) {
    const key = privateKeyToAccount(generatePrivateKey());
    const { facts, as } = watched(own, asked);
    const { facts: give = () => ({ fee: 1n }), sign = (text) => key.signMessage({ message: text }) } =
      own.standIn ?? {};
    return standIn({
      ...{ address: key.address, until: own.until, isEstimated: own.isEstimated },
      facts: (life) => facts(() => give(life), life),
      sign: (text) => as(text.startsWith("{") ? "act" : "text", () => sign(text, key)),
    });
  },
  read: ({ act }) => readAct(act),
  signerOf: (text, signature) => recoverMessageAddress({ message: text, signature: bytesToHex(signature) }),
};

// Hedera's accounts by their numbers: only its ledger knows an account's key, and here this does.
export const keys = new Map();
const pair = (kind) => {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const isEd = kind === "ed25519";
  const publicKey = isEd ? ed25519.getPublicKey(secret) : secp256k1.getPublicKey(secret, true);
  const sign = (bytes) =>
    isEd ? ed25519.sign(bytes, secret) : secp256k1.sign(keccak_256(bytes), secret).toCompactRawBytes();
  return { key: { kind, publicKey }, sign: (bytes) => ({ kind, publicKey, signature: sign(bytes) }) };
};
const hederaText = (text) => new TextEncoder().encode(`\x19Hedera Signed Message:\n${text.length}${text}`);
const onHedera = {
  ...{ network: "hedera:testnet", asset: "0.0.0", payTo: "0.0.6006", extra: { feePayer: "0.0.7007" } },
  protocols: ["x402"],
  ends: [false],
  // The kinds of account that can be paid from. A list signs with two of its three keys.
  accounts: ["ecdsaSecp256k1", "ed25519", "list"],
  nonsense: () => ({ nodes: ["0.0.3"], maxFee: "a lot" }),
  open(own, asked) {
    const kind = own.account ?? "ecdsaSecp256k1";
    const pairs = kind === "list" ? ["ed25519", "ecdsaSecp256k1", "ed25519"].map(pair) : [pair(kind)];
    const key = kind === "list" ? { kind, needed: 2, keys: pairs.map((one) => one.key) } : pairs[0].key;
    const signers = pairs.slice(0, 2);
    const address = `0.0.${10_000 + keys.size}`;
    keys.set(address, key);
    const { facts, as } = watched(own, asked);
    return hedera({
      address,
      key: own.key ?? key,
      facts: (life) => facts(() => ({ nodes: ["0.0.3", "0.0.4"], maxFee: 100_000_000n }), life),
      sign: (bodies) => as("act", () => bodies.map((body) => signers.map(({ sign }) => (own.by?.sign ?? sign)(body)))),
      signText: (text) => as("text", () => signers.map(({ sign }) => (own.by?.sign ?? sign)(hederaText(text)))),
    });
  },
  async read(payload) {
    const bytes = signedActFromPayload(payload);
    const { hash, signer, named: to, act } = await readSignedAct(bytes, "hedera:testnet");
    if (!isActSignedBy(bytes, keys.get(signer))) throw new Error("the account's key did not sign");
    const { validStart, validDuration, amount, feePayer } = act;
    const from = Number(validStart.seconds) * 1000;
    const nonce = `${feePayer}@${validStart.seconds}.${validStart.nanos}`;
    const until = new Date(from + Number(validDuration) * 1000);
    return { h: writeHashHex(hash), signer, to, amount: String(amount), nonce, begins: new Date(from), until, act };
  },
  signerOf: (text, bytes) => {
    const signatures = readSignatureMap(bytes);
    return [...keys].find(([, key]) => isSignedBy(key, hederaText(text), signatures))?.[0];
  },
};

const TEMPO = "eip155:42431";
/** What owners signed here. Only the ledger can say for which account that is good, and here this does. */
const signedByOwners = new Map();
const tempoLedger = {
  ...{
    network: TEMPO,
    asset: "0x20c0000000000000000000000000000000000000",
    protocols: ["mpp"],
    method: onTempo.METHOD,
  },
  payTo: "0x00000000000000000000000000000000000000a1",
  ends: [false],
  accounts: ["key", "owners"],
  nonsense: () => ({ maxFeePerGas: "a lot", gasLimit: 200_000n }),
  requestFor: (terms, h) => onTempo.requestFor({ ...terms, feePayer: true }, h),
  open(own, asked) {
    const key = generatePrivateKey();
    const isOwned = own.account === "owners";
    const signer = isOwned
      ? Account.fromConfig({ owners: [Account.fromSecp256k1(key)], threshold: 1 })
      : privateKeyToAccount(key);
    const { facts, as } = watched(own, asked);
    return tempo({
      address: own.address ?? signer.address,
      ...((own.type ?? isOwned) ? { type: "smart" } : {}),
      facts: (life) => facts(() => ({ maxFeePerGas: 40_000_000_000n, gasLimit: 200_000n, ...own.fee }), life),
      sign: (hash) => as("act", () => signer.sign({ hash })),
      signTypedData: (typed) =>
        as("text", async () => {
          const signature = await signer.signTypedData(typed);
          if (isOwned) signedByOwners.set(signature, { typed: hashTypedData(typed), address: signer.address });
          return signature;
        }),
    });
  },
  ownerOf(typed, signature) {
    const own = signedByOwners.get(signature);
    return own?.typed === hashTypedData(typed) ? own.address : undefined;
  },
  async read(payload) {
    const bytes = onTempo.signedActFromPayload(payload);
    const { hash, signer, named: to, act } = await readTempoAct(bytes, TEMPO);
    const until = new Date(Number(act.validBefore) * 1000);
    return { h: writeHashHex(hash), signer, to, amount: String(act.amount), nonce: keccak256(bytes), until, act };
  },
};

const STELLAR = "stellar:testnet";
export const stellarText = (text) => hash(new TextEncoder().encode(`Stellar Signed Message:\n${text}`));
const stellarAccounts = new Set();
const onStellar = {
  ...{ network: STELLAR, asset: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA", protocols: ["x402"] },
  ...{ payTo: "GAPU2VS5FGTQ36N2CRYNL52MRZ5B2PKQ5B5S53VQJ3IXM62OOA5HVFW6", extra: { areFeesSponsored: true } },
  ends: [true],
  accounts: ["key", "contract"],
  nonsense: () => ({ ledger: "the last one" }),
  open(own, asked) {
    const key = own.keypair ?? Keypair.random();
    const { facts, as } = watched(own, asked);
    const shared = { facts: (life) => facts(() => ({ ledger: 6_375_300 }), life) };
    const sign = (bytes) => (own.by?.sign ?? ((it) => key.sign(it)))(hash(bytes));
    if (own.account === "contract") {
      // What a contract's code takes is its own affair. This one's is a map, as that of a wallet of the test network.
      const value = (bytes) =>
        xdr.ScVal.fromJson({ map: [{ key: { symbol: "sig" }, val: { bytes: hexOf(sign(bytes)) } }] });
      const address = StrKey.encodeContract(crypto.getRandomValues(new Uint8Array(32)));
      stellarAccounts.add(address);
      return stellar({ ...shared, address, type: "smart", sign: (bytes) => as("act", () => value(bytes).toXdr()) });
    }
    stellarAccounts.add(key.publicKey());
    const signText = (text) => as("text", () => (own.by?.sign ?? ((it) => key.sign(it)))(stellarText(text)));
    return stellar({ ...shared, address: key.publicKey(), sign: (bytes) => as("act", () => sign(bytes)), signText });
  },
  async read(payload) {
    const { hash: h, signer, named: to, act } = await readStellarAct(stellarActFrom(payload), STELLAR);
    return { h: writeHashHex(h), signer, to, amount: String(act.amount), nonce: String(act.nonce), act };
  },
  signerOf(text, bytes) {
    if (bytes.length === 64) {
      const keys = [...stellarAccounts].filter((one) => StrKey.isValidEd25519PublicKey(one));
      return keys.find((one) => isSignatureOver(stellarText(text), one, bytes));
    }
    const { root_invocation: call, credentials } = xdr.SorobanAuthorizationEntry.fromXdr(bytes).toJson();
    const [under] = call.sub_invocations;
    const said = xdr.ScVal.fromJson(under.function.contract_fn.args[0]);
    return said.equals(nativeToScVal(text, { type: "string" })) ? credentials.address_v2.address : undefined;
  },
};

const XRPL = "xrpl:1";
/** The accounts that signed something here, by the key that signs for them. */
const xrplAccounts = new Map();
const bytesIn = (hex) => hexToBytes(`0x${hex}`);
const xrplPair = (algorithm) => keypairs.deriveKeypair(keypairs.generateSeed({ algorithm }));
const onXrpl = {
  ...{ network: XRPL, asset: "XRP", protocols: ["x402"], ends: [true] },
  ...{ payTo: "r4vk4aKivMmNNvW32L3Cck4BvTbohq644n", extra: { areFeesSponsored: false } },
  // Its next number is another each time it is asked, as once a payment has used one up. Two acts by one number are one act.
  accounts: ["ecdsa-secp256k1", "ed25519", "regular"],
  nonsense: () => ({ number: "the next", ledger: 688_350, fee: 12n }),
  open(own, asked) {
    const isRegularKey = own.account === "regular";
    const pair = xrplPair(own.account === "ed25519" ? "ed25519" : "ecdsa-secp256k1");
    const address = keypairs.deriveAddress(isRegularKey ? xrplPair("ed25519").publicKey : pair.publicKey);
    xrplAccounts.set(pair.publicKey.toLowerCase(), address);
    const { facts, as } = watched(own, asked);
    const { privateKey } = own.by ?? pair;
    return xrpl({
      ...{ address, publicKey: bytesIn(pair.publicKey), ...(isRegularKey && { isRegularKey }) },
      facts: (life) => facts(() => ({ number: 688_310 + asked.facts, ledger: 688_350, fee: 12n }), life),
      sign: (bytes) => {
        const isText = new TextDecoder().decode(bytes).startsWith("Legal Context Protocol");
        return as(isText ? "text" : "act", () => bytesIn(keypairs.sign(hexOf(bytes), privateKey)));
      },
    });
  },
  async read(payload) {
    const { hash: h, signer, named: to, act } = await readXrplAct(xrplActFrom(payload), XRPL);
    const nonce = `${signer} ${act.byTicket ? "ticket" : "number"} ${act.number}`;
    return { h: writeHashHex(h), signer, to, amount: act.amount, nonce, act };
  },
  signerOf(text, bytes) {
    const key = bytes.slice(0, 33);
    const isGood = isXrplSignature(new TextEncoder().encode(text), key, bytes.slice(33));
    return isGood ? xrplAccounts.get(hexOf(key)) : undefined;
  },
};

const ALGORAND = "algorand:SGO1GKSzyE7IEPItTxCByw9x8FmnrCDe";
const FEE_PAYER = "NGQUSKKX55E6DGM7ROXXNVNCOQEVBMXVTL4R4HAVX4GS36UDLAFKBAL6SA";
const algorandAccounts = new Map();
const onAlgorand = {
  ...{ network: ALGORAND, asset: "10458941", protocols: ["x402"], ends: [true], extra: { feePayer: FEE_PAYER } },
  payTo: "OFSGZZJ5DT75DBCR543RUXD26SO633KMLNRZCV3S7KOTPRSAJOXMBHXARU",
  // A round passes each time it is asked. Two acts of one round for one H are one act.
  // A salted key's signature is not checked by anybody but its ledger, so this one's is bytes alone.
  accounts: ["key", "rekeyed", "salted"],
  nonsense: () => ({ round: "the last", fee: 1000n }),
  open(own, asked) {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const signedBy = algorandAddress(ed25519.getPublicKey(secret));
    const saltedKey = { scheme: "f1", salt: 7, publicKey: crypto.getRandomValues(new Uint8Array(1793)) };
    const salted = Uint8Array.of(...new TextEncoder().encode("PQAf1"), saltedKey.salt, ...saltedKey.publicKey);
    const kinds = {
      key: { address: signedBy },
      rekeyed: { address: algorandAddress(crypto.getRandomValues(new Uint8Array(32))), signedBy },
      salted: { address: algorandAddress(sha512_256(salted)), saltedKey },
    };
    const kind = kinds[own.account ?? "key"];
    algorandAccounts.set(signedBy, kind.address);
    const { facts, as } = watched(own, asked);
    return algorand({
      ...kind,
      facts: (life) => facts(() => ({ round: 70_702_439 + asked.facts, fee: 1000n }), life),
      sign: (bytes) => {
        const what = bytes[0] === "M".charCodeAt(0) ? "text" : "act";
        const signature =
          own.by?.sign ?? ((it) => (kind.saltedKey ? new Uint8Array(1232).fill(5) : ed25519.sign(it, secret)));
        return as(what, () => signature(bytes));
      },
    });
  },
  async read(payload) {
    const { hash: h, signer, named: to, act } = await readAlgorandAct(algorandActFrom(payload), ALGORAND);
    return { h: writeHashHex(h), signer, to, amount: String(act.amount), nonce: act.id, act };
  },
  signerOf(text, bytes) {
    const message = new TextEncoder().encode(`MX${text}`);
    return [...algorandAccounts].find(([by]) => isAlgorandSignature(message, by, bytes))?.[1];
  },
};

const SOLANA = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
const inBase58 = (bytes) => getAddressDecoder().decode(bytes);
const random = () => crypto.getRandomValues(new Uint8Array(32));
/** The accounts that signed something here. */
const solanaAccounts = new Set();
const onSolana = {
  ...{ network: SOLANA, protocols: ["x402", "mpp"], method: onSolanaByMpp.METHOD, ends: [true], movesNothing: true },
  asset: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU",
  payTo: "Gm73EoT7hDctQBvRj6ZDk2Qme4gDDwKwn4rNbhMBtVLM",
  feePayer: "9mFLWsUhBhCJBXPhNvY3oNcKGfWqJvpp5Wr9JvtkbBAd",
  nonsense: () => ({ blockhash: "the latest", decimals: 6 }),
  extraFor: (h) => onSolanaByX402.extraFor(onSolana.feePayer, h),
  requestFor: (terms, h) => onSolanaByMpp.requestFor({ ...terms, feePayer: onSolana.feePayer, decimals: 6 }, h),
  // The blockhash is another each time it is asked. Two acts by one for one H are one act.
  open(own, asked) {
    const secret = random();
    const address = inBase58(ed25519.getPublicKey(secret));
    solanaAccounts.add(address);
    const { facts, as } = watched(own, asked);
    return solana({
      address,
      facts: (life) => facts(() => ({ blockhash: inBase58(random()), decimals: 6 }), life),
      sign: (bytes) => {
        const isText = new TextDecoder().decode(bytes).startsWith("Legal Context Protocol");
        return as(isText ? "text" : "act", () => (own.by?.sign ?? ((it) => ed25519.sign(it, secret)))(bytes));
      },
    });
  },
  async read(payload) {
    const from = "type" in payload ? onSolanaByMpp : onSolanaByX402;
    const { hash: h, signer, named, act } = await readSolanaAct(from.signedActFromPayload(payload), SOLANA);
    const to = named === (await tokenAccountOf(onSolana.payTo, act.mint)) ? onSolana.payTo : named;
    return { h: writeHashHex(h), signer, to, amount: String(act.amount), nonce: keccak256(act.message), act };
  },
  async signerOf(text, bytes) {
    for (const one of solanaAccounts)
      if (await isSolanaSignature(new TextEncoder().encode(text), one, bytes)) return one;
    return undefined;
  },
};

const CARDANO = "cardano:preprod";
/** One value of CBOR and where the next begins: as much of it as a wallet's signed text has. */
function valueAt(bytes, at) {
  const [kind, small] = [bytes[at] >> 5, bytes[at] & 31];
  const long = { 24: 1, 25: 2 }[small] ?? 0;
  const size = long === 0 ? small : [...bytes.slice(at + 1, at + 1 + long)].reduce((sum, byte) => sum * 256 + byte, 0);
  let next = at + 1 + long;
  if (kind === 0) return [size, next];
  if (kind === 1) return [-1 - size, next];
  if (kind === 2) return [bytes.slice(next, next + size), next + size];
  if (kind === 3) return [new TextDecoder().decode(bytes.slice(next, next + size)), next + size];
  if (kind === 7) return [small === 21, next];
  const items = [];
  for (let i = 0; i < size * (kind === 5 ? 2 : 1); i++) {
    const [item, after] = valueAt(bytes, next);
    items.push(item);
    next = after;
  }
  if (kind === 4) return [items, next];
  return [new Map(items.flatMap((item, i) => (i % 2 === 0 ? [[item, items[i + 1]]] : []))), next];
}
const onCardano = {
  ...{ network: CARDANO, asset: "lovelace", protocols: ["x402"], ends: [true], extra: { areFeesSponsored: false } },
  payTo: "addr_test1qqdmlqe2d8k4w5ypeplrlwsyjjcv6drhy6c79w4gkx5s0r25vmy8f3egyqf98us0ru08nallxzvpt3rj5ltmnmst5apsv9cvu6",
  nonsense: () => ({ unspent: "all of it", rates: {} }),
  // It holds another output each time it is asked. Two acts that spend the same for one H are one act. An output may hold as little as
  // it likes here, so that the amounts are those of the other ledgers; the real numbers are in cardano.test.mjs.
  open(own, asked) {
    const secret = own.secret ?? random();
    const publicKey = ed25519.getPublicKey(secret);
    const address = own.address ?? writeAddress(Uint8Array.of(0x60, ...blake2b(publicKey, { dkLen: 28 })));
    const rates = { fee: 155_381n, feePerByte: 44n, coinPerByte: 0n };
    const { facts, as } = watched(own, asked);
    return cardano({
      ...{ address, publicKey },
      facts: (life) =>
        facts(() => ({ unspent: [{ id: `${hexOf(random())}#0`, holds: { lovelace: 5_000_000n } }], rates }), life),
      sign: (bytes) =>
        as(bytes.length === 32 ? "act" : "text", () => (own.by?.sign ?? ((it) => ed25519.sign(it, secret)))(bytes)),
    });
  },
  async read(payload) {
    const { hash: h, signers, act } = await readCardanoAct(cardanoActFrom(payload), CARDANO);
    const { address: to, holds } = act.outputs[0];
    const signer = writeAddress(Uint8Array.of(0x60, ...hexToBytes(`0x${signers[0]}`)));
    return { h: writeHashHex(h), signer, to, amount: String(holds.lovelace), nonce: act.id, act };
  },
  signerOf(text, bytes) {
    const [[head, beside, payload, signature], behind] = valueAt(bytes, 0);
    const [key, end] = valueAt(bytes, behind);
    const [signedHead] = valueAt(head, 0);
    const point = key.get(-2);
    // What the key signs: the text in COSE's frame.
    const size = payload.length;
    const framed = Uint8Array.of(
      ...[0x84, 0x6a, ...new TextEncoder().encode("Signature1"), 0x58, head.length, ...head, 0x40],
      ...(size < 256 ? [0x58, size] : [0x59, size >> 8, size & 255]),
      ...payload,
    );
    const isWhole =
      end === bytes.length && beside.get("hashed") === false && signedHead.get(1) === -8 && key.get(3) === -8;
    const isKey = key.get(1) === 1 && key.get(-1) === 6;
    const isGood = isWhole && isKey && new TextDecoder().decode(payload) === text;
    const address = writeAddress(Uint8Array.of(0x60, ...blake2b(point, { dkLen: 28 })));
    if (!isGood || writeAddress(signedHead.get("address")) !== address) return undefined;
    return ed25519.verify(signature, framed, point) ? address : undefined;
  },
};

export const LEDGERS = {
  "stand-in": standin,
  hedera: onHedera,
  tempo: tempoLedger,
  stellar: onStellar,
  xrpl: onXrpl,
  algorand: onAlgorand,
  solana: onSolana,
  cardano: onCardano,
};

/** Why a part cannot pay what is asked, as the package has it: what a part throws says why too. */
export const whyNot = (part, asked, h) => {
  try {
    return part.whyNot(asked, h);
  } catch ({ message }) {
    return message;
  }
};
