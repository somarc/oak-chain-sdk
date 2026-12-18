/**
 * Oak Chain SDK - Signed admission envelope (EIP-712)
 *
 * A write or delete is signed as OakWrite / OakDelete typed data
 * (`eth_signTypedData_v4`). The validator recomputes the digest from the form
 * fields, the message and the binary it receives; the digest is the proposalId,
 * so a signature cannot be replayed under another id, binary or path.
 *
 * Field order is the type definition: never reorder.
 */

import type {
  ContentPath,
  EnvelopeDeleteProposal,
  EnvelopeDomain,
  EnvelopeWriteProposal,
  OakDeleteValue,
  OakWriteValue,
  ProposalId,
  Signature,
  TransactionHash,
  WalletAddress,
} from '../types';
import { keccak256 } from './keccak';

export const ENVELOPE_VERSION = 1;
export const ZERO_BYTES32 = `0x${'00'.repeat(32)}` as const;

/** EIP-712 type field. */
export interface TypedDataField {
  name: string;
  type: string;
}

export type EnvelopePrimaryType = 'OakWrite' | 'OakDelete';

/**
 * OakWrite and OakDelete type definitions (without EIP712Domain), in the shape
 * ethers' `signTypedData(domain, types, value)` takes.
 */
export const ENVELOPE_TYPES: Readonly<Record<EnvelopePrimaryType, readonly TypedDataField[]>> = Object.freeze({
  OakWrite: Object.freeze([
    { name: 'wallet', type: 'address' },
    { name: 'namespace', type: 'string' },
    { name: 'organization', type: 'string' },
    { name: 'contentType', type: 'string' },
    { name: 'messageHash', type: 'bytes32' },
    { name: 'binarySha256', type: 'bytes32' },
    { name: 'binarySize', type: 'uint64' },
    { name: 'mimeType', type: 'string' },
    { name: 'createdAt', type: 'uint64' },
    { name: 'deadline', type: 'uint64' },
    { name: 'salt', type: 'bytes32' },
  ]),
  OakDelete: Object.freeze([
    { name: 'wallet', type: 'address' },
    { name: 'namespace', type: 'string' },
    { name: 'contentPath', type: 'string' },
    { name: 'deadline', type: 'uint64' },
    { name: 'salt', type: 'bytes32' },
  ]),
});

// EIP712Domain members in EIP-712 order; only those present are part of the type.
const DOMAIN_FIELDS: readonly TypedDataField[] = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
  { name: 'salt', type: 'bytes32' },
];

const UINT64_MAX = (1n << 64n) - 1n;
const UINT256_MAX = (1n << 256n) - 1n;
const ORGANIZATION = /^[a-zA-Z0-9_-]{1,64}$/;
const ENCODER = new TextEncoder();

// =============================================================================
// HEX
// =============================================================================

export function toHex(bytes: Uint8Array): `0x${string}` {
  let out = '0x';
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0');
  return out as `0x${string}`;
}

function fromHex(value: string): Uint8Array {
  const clean = value.replace(/^0x/i, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function bytes32(value: unknown, name: string): Uint8Array {
  if (value instanceof Uint8Array && value.length === 32) return value;
  if (typeof value === 'string' && /^(0x)?[0-9a-fA-F]{64}$/.test(value)) return fromHex(value);
  throw new Error(`${name} must be 32 bytes (0x + 64 hex), got ${String(value)}`);
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((size, part) => size + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** keccak256 of a UTF-8 string, as 0x-hex. */
export function keccakText(text: string): `0x${string}` {
  return toHex(keccak256(ENCODER.encode(text)));
}

// =============================================================================
// EIP-712 ENCODING
// =============================================================================

function uint(value: unknown, max: bigint, name: string): Uint8Array {
  let number: bigint;
  try {
    number = BigInt(value as string | number | bigint);
  } catch {
    throw new Error(`${name} must be an unsigned integer, got ${String(value)}`);
  }
  if (number < 0n || number > max) throw new Error(`${name} out of range: ${String(value)}`);
  const out = new Uint8Array(32);
  for (let index = 31; index >= 0 && number > 0n; index--) {
    out[index] = Number(number & 0xffn);
    number >>= 8n;
  }
  return out;
}

function encodeField(field: TypedDataField, value: unknown): Uint8Array {
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') throw new Error(`${field.name} must be a string, got ${typeof value}`);
      return keccak256(ENCODER.encode(value));
    case 'bytes32':
      return bytes32(value, field.name);
    case 'address': {
      if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
        throw new Error(`${field.name} must be a 0x-prefixed 20-byte address, got ${String(value)}`);
      }
      const out = new Uint8Array(32);
      out.set(fromHex(value), 12);
      return out;
    }
    case 'uint64':
      return uint(value, UINT64_MAX, field.name);
    case 'uint256':
      return uint(value, UINT256_MAX, field.name);
    default:
      throw new Error(`unsupported EIP-712 type ${field.type}`);
  }
}

const typeString = (primaryType: string, fields: readonly TypedDataField[]): string =>
  `${primaryType}(${fields.map((field) => `${field.type} ${field.name}`).join(',')})`;

function encodeWith(primaryType: string, fields: readonly TypedDataField[], value: object): Uint8Array {
  const record = value as Record<string, unknown>;
  for (const field of fields) {
    if (record[field.name] === undefined || record[field.name] === null) {
      throw new Error(`${primaryType}.${field.name} is missing`);
    }
  }
  return concat([
    keccak256(ENCODER.encode(typeString(primaryType, fields))),
    ...fields.map((field) => encodeField(field, record[field.name])),
  ]);
}

function fieldsOf(primaryType: EnvelopePrimaryType): readonly TypedDataField[] {
  const fields = ENVELOPE_TYPES[primaryType];
  if (!fields) throw new Error(`unknown envelope type ${String(primaryType)}`);
  return fields;
}

/** The EIP712Domain fields present in a domain, in EIP-712 order. */
export function domainFields(domain: EnvelopeDomain): TypedDataField[] {
  const record = domain as unknown as Record<string, unknown>;
  return DOMAIN_FIELDS.filter((field) => record[field.name] !== undefined && record[field.name] !== null);
}

/** hashStruct(OakWrite | OakDelete value). */
export function hashStruct(primaryType: EnvelopePrimaryType, value: OakWriteValue | OakDeleteValue): `0x${string}` {
  return toHex(keccak256(encodeWith(primaryType, fieldsOf(primaryType), value)));
}

/** The domain separator: hashStruct(EIP712Domain). Mock domains have no chainId. */
export function domainSeparator(domain: EnvelopeDomain): `0x${string}` {
  const fields = domainFields(domain);
  if (!fields.some((field) => field.name === 'name')) throw new Error('envelope domain needs a name');
  return toHex(keccak256(encodeWith('EIP712Domain', fields, domain)));
}

/**
 * keccak256(0x19 0x01 ‖ domainSeparator ‖ hashStruct(value)): what the wallet
 * signs, and the proposalId.
 */
export function envelopeDigest(
  domain: EnvelopeDomain,
  primaryType: EnvelopePrimaryType,
  value: OakWriteValue | OakDeleteValue
): ProposalId {
  return toHex(keccak256(concat([
    Uint8Array.of(0x19, 0x01),
    fromHex(domainSeparator(domain)),
    fromHex(hashStruct(primaryType, value)),
  ]))) as ProposalId;
}

/**
 * The full `eth_signTypedData_v4` payload (with EIP712Domain), for wallets
 * that take JSON typed data directly (MetaMask, viem's signTypedData).
 */
export function toTypedDataV4(
  domain: EnvelopeDomain,
  primaryType: EnvelopePrimaryType,
  value: OakWriteValue | OakDeleteValue
): {
  domain: EnvelopeDomain;
  types: Record<string, TypedDataField[]>;
  primaryType: EnvelopePrimaryType;
  message: OakWriteValue | OakDeleteValue;
} {
  return {
    domain,
    types: { EIP712Domain: domainFields(domain), [primaryType]: [...fieldsOf(primaryType)] },
    primaryType,
    message: value,
  };
}

// =============================================================================
// DOMAIN
// =============================================================================

/**
 * Normalize the domain published as `envelopeDomain` in a
 * `GET /v1/blockchain/config` body. Returns null when the validator publishes
 * none (before genesis, or a validator without signed admission).
 */
export function parseEnvelopeDomain(config: unknown): EnvelopeDomain | null {
  const raw = (config as { envelopeDomain?: unknown } | null | undefined)?.envelopeDomain;
  if (!raw || typeof raw !== 'object') return null;
  const record = raw as Record<string, unknown>;
  if (record.name === undefined || record.version === undefined || record.salt === undefined || record.salt === null) {
    return null;
  }
  const domain: EnvelopeDomain = {
    name: String(record.name),
    version: String(record.version),
    salt: `0x${String(record.salt).replace(/^0x/i, '').toLowerCase()}`,
  };
  bytes32(domain.salt, 'envelopeDomain.salt');
  if (record.chainId !== undefined && record.chainId !== null && record.chainId !== '') {
    const chainId = Number(record.chainId);
    if (!Number.isSafeInteger(chainId)) throw new Error(`envelopeDomain.chainId is not an integer: ${String(record.chainId)}`);
    domain.chainId = chainId;
  }
  return domain;
}

// =============================================================================
// VALUES
// =============================================================================

/** Binary input accepted by envelope writes. */
export type BinaryInput = Uint8Array | ArrayBuffer | Blob;

async function bytesOf(binary: BinaryInput): Promise<Uint8Array> {
  if (binary instanceof Uint8Array) return binary;
  if (binary instanceof ArrayBuffer) return new Uint8Array(binary);
  if (typeof Blob !== 'undefined' && binary instanceof Blob) return new Uint8Array(await binary.arrayBuffer());
  throw new Error('binary must be a Uint8Array, ArrayBuffer or Blob');
}

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle
    ?? (await import('node:crypto') as unknown as { webcrypto: Crypto }).webcrypto.subtle;
  // Copy into a plain ArrayBuffer-backed view (BufferSource typing, shared buffers).
  return new Uint8Array(await subtle.digest('SHA-256', new Uint8Array(bytes)));
}

function randomBytes32(): `0x${string}` {
  const bytes = new Uint8Array(32);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { randomBytes } = require('crypto') as { randomBytes: (size: number) => Uint8Array };
    bytes.set(randomBytes(32));
  }
  return toHex(bytes);
}

function envelopeNamespace(namespace: string | undefined | null): string {
  if (namespace === undefined || namespace === null || namespace === '') return '';
  const value = namespace.toLowerCase();
  if (!/^0x[0-9a-f]{40}$/.test(value)) throw new Error(`namespace must be a 0x-prefixed 20-byte address: ${namespace}`);
  return value;
}

function envelopeOrganization(organization: string | undefined | null): string {
  const value = organization ?? '';
  if (value !== '' && !ORGANIZATION.test(value)) {
    throw new Error(`organization must match ^[a-zA-Z0-9_-]{1,64}$: ${organization}`);
  }
  return value;
}

function requireMessage(message: unknown): string {
  if (typeof message !== 'string' || message.length === 0) {
    throw new Error('message is required and must be a non-empty string (validator: 400 message_required)');
  }
  return message;
}

function requireDomain(domain: EnvelopeDomain | null | undefined): EnvelopeDomain {
  if (!domain || typeof domain !== 'object' || !domain.name) {
    throw new Error('an envelope needs the cluster domain (envelopeDomain from GET /v1/blockchain/config)');
  }
  return domain;
}

/** Parameters of an envelope write. */
export interface EnvelopeWriteParams {
  /** Content (required, non-empty); its keccak256 is signed */
  message: string;
  /** Content type, [a-zA-Z0-9_-]{1,64} (default "page") */
  contentType?: string;
  /** Organization scope, [a-zA-Z0-9_-]{1,64}, or omitted */
  organization?: string;
  /** Another wallet's namespace (enterprise writers); omit for your own */
  namespace?: string;
  /** Optional binary; its SHA-256 and size are signed */
  binary?: BinaryInput;
  /** MIME type of the binary (default application/octet-stream) */
  mimeType?: string;
  /** File name for the multipart part */
  filename?: string;
  /** Client time in ms (default now) */
  createdAt?: number;
  /** Admission deadline in seconds (default now + ttlSeconds) */
  deadline?: number;
  /** Lifetime when no deadline is given (default 3600 s) */
  ttlSeconds?: number;
  /** bytes32 salt (default random) */
  salt?: `0x${string}`;
  /** Payment tx hash; defaults to the proposalId (simulated settlement) */
  ethereumTxHash?: TransactionHash;
}

/** Parameters of an envelope delete. */
export interface EnvelopeDeleteParams {
  /** Exactly the path to delete (signed) */
  contentPath: ContentPath;
  /** Another wallet's namespace (enterprise writers); omit for your own */
  namespace?: string;
  /** Admission deadline in seconds (default now + ttlSeconds) */
  deadline?: number;
  /** Lifetime when no deadline is given (default 3600 s) */
  ttlSeconds?: number;
  /** bytes32 salt (default random) */
  salt?: `0x${string}`;
  /** Payment tx hash; defaults to the proposalId (simulated settlement) */
  ethereumTxHash?: TransactionHash;
}

const nowSeconds = (): number => Math.floor(Date.now() / 1000);

/**
 * The OakWrite value for a message and optional binary (what gets signed).
 */
export async function envelopeWriteValue(
  wallet: string,
  params: Omit<EnvelopeWriteParams, 'ethereumTxHash' | 'filename'>
): Promise<{ value: OakWriteValue; bytes: Uint8Array | null }> {
  const message = requireMessage(params.message);
  const bytes = params.binary === undefined || params.binary === null ? null : await bytesOf(params.binary);
  if (!bytes && params.mimeType) throw new Error('mimeType is only signed with a binary');
  const contentType = params.contentType ?? 'page';
  if (!ORGANIZATION.test(contentType)) throw new Error(`contentType must match ^[a-zA-Z0-9_-]{1,64}$: ${contentType}`);
  const value: OakWriteValue = {
    wallet: wallet.toLowerCase() as WalletAddress,
    namespace: envelopeNamespace(params.namespace),
    organization: envelopeOrganization(params.organization),
    contentType,
    messageHash: keccakText(message),
    binarySha256: bytes ? toHex(await sha256(bytes)) : ZERO_BYTES32,
    binarySize: bytes ? bytes.length : 0,
    mimeType: bytes ? (params.mimeType || 'application/octet-stream') : '',
    createdAt: params.createdAt ?? Date.now(),
    deadline: params.deadline ?? nowSeconds() + (params.ttlSeconds ?? 3600),
    salt: toHex(bytes32(params.salt ?? randomBytes32(), 'salt')),
  };
  return { value, bytes };
}

/** The OakDelete value (what gets signed). */
export function envelopeDeleteValue(
  wallet: string,
  params: Omit<EnvelopeDeleteParams, 'ethereumTxHash'>
): OakDeleteValue {
  if (!params.contentPath) throw new Error('delete needs a contentPath (it is signed)');
  return {
    wallet: wallet.toLowerCase() as WalletAddress,
    namespace: envelopeNamespace(params.namespace),
    contentPath: String(params.contentPath),
    deadline: params.deadline ?? nowSeconds() + (params.ttlSeconds ?? 3600),
    salt: toHex(bytes32(params.salt ?? randomBytes32(), 'salt')),
  };
}

// =============================================================================
// SIGNING
// =============================================================================

/**
 * Signer able to sign EIP-712 typed data, as ethers v6 signers do:
 * `signTypedData(domain, types, value)` with types excluding EIP712Domain.
 */
export interface TypedDataSigner {
  getAddress(): Promise<string>;
  signTypedData(
    domain: EnvelopeDomain,
    types: Record<string, TypedDataField[]>,
    value: Record<string, unknown>
  ): Promise<string>;
}

function typedDataSigner(signer: { getAddress(): Promise<string>; signTypedData?: unknown }): TypedDataSigner {
  if (typeof signer.signTypedData !== 'function') {
    throw new Error('envelope signing needs a signer with signTypedData(domain, types, value) (e.g. an ethers v6 Signer)');
  }
  return signer as TypedDataSigner;
}

/**
 * Sign a write as an OakWrite envelope. The proposalId is the EIP-712 digest.
 */
export async function signEnvelopeWrite(
  signer: { getAddress(): Promise<string>; signTypedData?: unknown },
  domain: EnvelopeDomain,
  params: EnvelopeWriteParams
): Promise<EnvelopeWriteProposal> {
  const typed = typedDataSigner(signer);
  requireDomain(domain);
  const { value, bytes } = await envelopeWriteValue(await typed.getAddress(), params);
  const proposalId = envelopeDigest(domain, 'OakWrite', value);
  const signature = await typed.signTypedData(
    domain,
    { OakWrite: [...ENVELOPE_TYPES.OakWrite] },
    value as unknown as Record<string, unknown>
  ) as Signature;
  return {
    envelopeVersion: String(ENVELOPE_VERSION) as '1',
    walletAddress: value.wallet,
    signature,
    proposalId,
    ethereumTxHash: params.ethereumTxHash ?? (proposalId as TransactionHash),
    createdAt: String(value.createdAt),
    deadline: String(value.deadline),
    salt: value.salt,
    message: params.message,
    contentType: value.contentType,
    organization: value.organization,
    namespace: value.namespace,
    mimeType: value.mimeType,
    ...(bytes ? { binary: { data: bytes, mimeType: value.mimeType, filename: params.filename } } : {}),
  };
}

/**
 * Sign a delete as an OakDelete envelope. The proposalId is the EIP-712 digest.
 */
export async function signEnvelopeDelete(
  signer: { getAddress(): Promise<string>; signTypedData?: unknown },
  domain: EnvelopeDomain,
  params: EnvelopeDeleteParams
): Promise<EnvelopeDeleteProposal> {
  const typed = typedDataSigner(signer);
  requireDomain(domain);
  const value = envelopeDeleteValue(await typed.getAddress(), params);
  const proposalId = envelopeDigest(domain, 'OakDelete', value);
  const signature = await typed.signTypedData(
    domain,
    { OakDelete: [...ENVELOPE_TYPES.OakDelete] },
    value as unknown as Record<string, unknown>
  ) as Signature;
  return {
    envelopeVersion: String(ENVELOPE_VERSION) as '1',
    walletAddress: value.wallet,
    signature,
    proposalId,
    ethereumTxHash: params.ethereumTxHash ?? (proposalId as TransactionHash),
    deadline: String(value.deadline),
    salt: value.salt,
    contentPath: value.contentPath,
    namespace: value.namespace,
  };
}
