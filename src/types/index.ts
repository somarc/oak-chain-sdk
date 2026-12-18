/**
 * Oak Chain SDK - Core Types
 * 
 * Type definitions for the Oak Chain decentralized content repository.
 */

import type { Signer } from '../signing';

// =============================================================================
// WALLET & IDENTITY
// =============================================================================

/**
 * Ethereum wallet address (0x-prefixed, 42 characters)
 */
export type WalletAddress = `0x${string}`;

/**
 * Ethereum transaction hash
 */
export type TransactionHash = `0x${string}`;

/**
 * Oak Chain proposal identifier (chain-backed bytes32 hex)
 */
export type ProposalId = `0x${string}`;

/**
 * IPFS Content Identifier (CIDv1)
 */
export type CID = string;

/**
 * Signature from wallet (secp256k1)
 */
export type Signature = `0x${string}`;

// =============================================================================
// CONTENT PATHS
// =============================================================================

/**
 * Oak Chain content path
 * Format: /oak-chain/{L1}/{L2}/{L3}/0x{wallet}/{organization}/content/...
 */
export type ContentPath = string;

/**
 * JCR node types supported by Oak Chain
 */
export type NodeType = 
  | 'nt:unstructured'
  | 'nt:folder'
  | 'nt:file'
  | 'nt:resource'
  | 'dam:Asset'
  | 'cq:Page'
  | 'cq:PageContent';

/**
 * Content node in Oak Chain
 */
export interface ContentNode {
  /** JCR primary type */
  'jcr:primaryType': NodeType;
  /** JCR mixin types */
  'jcr:mixinTypes'?: string[];
  /** Creation timestamp */
  'jcr:created'?: string;
  /** Last modified timestamp */
  'jcr:lastModified'?: string;
  /** Author wallet address */
  'oak:author'?: WalletAddress;
  /** Content signature */
  'oak:signature'?: Signature;
  /** Child nodes */
  [key: string]: unknown;
}

/**
 * Binary reference in Oak Chain (CID-only model)
 */
export interface BinaryReference {
  /** IPFS CID of the binary */
  'ipfs:cid': CID;
  /** MIME type */
  'jcr:mimeType': string;
  /** File size in bytes */
  size: number;
  /** Original filename */
  filename?: string;
}

// =============================================================================
// PAYMENT
// =============================================================================

/**
 * Payment class carried through contract and policy surfaces.
 *
 * This is not a public latency bucket.
 */
export type PaymentTier = 'priority' | 'express' | 'standard';

/**
 * Compatibility-only payment-class configuration
 */
export interface PaymentTierConfig {
  /** Tier name */
  tier: PaymentTier;
  /** Price in wei */
  priceWei: bigint;
  /** Price in ETH (display) */
  priceEth: string;
  /** Confirmation time in seconds */
  confirmationTime: number;
  /** Description */
  description: string;
}

/**
 * Payment request for write operation
 */
export interface PaymentRequest {
  /** Payer wallet address */
  wallet: WalletAddress;
  /** Payment tier */
  tier: PaymentTier;
  /** Amount in wei */
  amount: bigint;
  /** Optional: specific path being paid for */
  path?: ContentPath;
}

/**
 * Payment receipt from smart contract
 */
export interface PaymentReceipt {
  /** Transaction hash */
  txHash: TransactionHash;
  /** Block number */
  blockNumber: number;
  /** Payment ID from contract */
  paymentId: string;
  /** Tier paid for */
  tier: PaymentTier;
  /** Amount paid in wei */
  amount: bigint;
  /** Timestamp */
  timestamp: number;
  /** Expiration timestamp */
  expiresAt: number;
}

// =============================================================================
// WRITE PROPOSALS
// =============================================================================

/**
 * Legacy write proposal (EIP-191 `personal_sign` over `message`, client-chosen
 * proposalId). Admitted only by mock validators whose `admission.envelope` is
 * `both`; prefer {@link EnvelopeWriteProposal}.
 */
export interface WriteProposal {
  /** Client-supplied bytes32 proposal ID */
  proposalId: ProposalId;
  /** Author wallet address */
  walletAddress: WalletAddress;
  /** Backward-compatible wallet field (use walletAddress) */
  wallet?: WalletAddress;
  /** Organization/brand scope */
  organization?: string;
  /** Target namespace (another wallet's address, for enterprise writers); omit for your own */
  namespace?: string;
  /** Content to write (required, non-empty; verified exactly as submitted) */
  message: string;
  /** Content type (default "page") */
  contentType?: string;
  /** Payment transaction hash (the proposalId under simulated settlement) */
  ethereumTxHash: TransactionHash;
  /** Signature of the proposal */
  signature: Signature;
  /** Optional binary, sent as the multipart `file` part */
  binary?: BinaryUpload;
  /** Optional client identifier */
  clientId?: string;
}

/**
 * A binary attached to a write. It travels to the validator as the multipart
 * `file` part; the validator stores it (no client-side IPFS upload).
 */
export interface BinaryUpload {
  /** The bytes */
  data: Uint8Array;
  /** MIME type (signed in an envelope write) */
  mimeType: string;
  /** File name for the multipart part */
  filename?: string;
}

/**
 * Write proposal response
 */
export interface WriteProposalResponse {
  /** Proposal ID */
  proposalId: string;
  /** Type */
  type?: 'WRITE';
  /** State */
  state?: 'PENDING' | 'VERIFIED' | 'COMMITTED' | 'REJECTED';
  /** Response message */
  message?: string;
  /** Payment transaction hash */
  ethereumTxHash?: TransactionHash;
  /** Timeout timestamp */
  timeoutTimestamp?: number;
  /** Wallet address */
  wallet?: WalletAddress;
  /** Full path where content was written */
  storagePath?: ContentPath;
  /** Content type */
  contentType?: string;
  /** "envelope" when the validator derived the proposalId from the envelope */
  proposalIdSource?: string;
  /** Error code if rejected (e.g. message_required, signature_invalid) */
  code?: string;
  /** Error message if rejected */
  error?: string;
}

/**
 * Legacy delete proposal (EIP-191 `personal_sign` over `contentPath`).
 * Prefer {@link EnvelopeDeleteProposal}.
 */
export interface DeleteProposal {
  /** Client-supplied bytes32 proposal ID */
  proposalId: ProposalId;
  /** Author wallet address */
  walletAddress: WalletAddress;
  /** Backward-compatible wallet field (use walletAddress) */
  wallet?: WalletAddress;
  /** Full path to delete */
  contentPath: ContentPath;
  /** Target namespace (another wallet's address, for enterprise writers); omit for your own */
  namespace?: string;
  /** Payment transaction hash (the proposalId under simulated settlement) */
  ethereumTxHash: TransactionHash;
  /** Signature of the proposal */
  signature: Signature;
  /** Optional client identifier */
  clientId?: string;
}

// =============================================================================
// SIGNED ADMISSION ENVELOPE (EIP-712)
// =============================================================================

/**
 * EIP-712 domain of a cluster, published as `envelopeDomain` by
 * `GET /v1/blockchain/config`. Mock validators omit `chainId`.
 */
export interface EnvelopeDomain {
  /** "Oak Chain" */
  name: string;
  /** "1" */
  version: string;
  /** Payment mode's chain id (absent in mock) */
  chainId?: number;
  /** The cluster's genesis integrityDigest (bytes32) */
  salt: `0x${string}`;
}

/** The OakWrite typed-data value the wallet signs. */
export interface OakWriteValue {
  wallet: WalletAddress;
  namespace: string;
  organization: string;
  contentType: string;
  messageHash: `0x${string}`;
  binarySha256: `0x${string}`;
  binarySize: number;
  mimeType: string;
  createdAt: number;
  deadline: number;
  salt: `0x${string}`;
}

/** The OakDelete typed-data value the wallet signs. */
export interface OakDeleteValue {
  wallet: WalletAddress;
  namespace: string;
  contentPath: string;
  deadline: number;
  salt: `0x${string}`;
}

/**
 * Write admitted with the signed EIP-712 envelope. Every field except
 * `binary` is sent as a form field; `proposalId` is the envelope digest.
 */
export interface EnvelopeWriteProposal {
  envelopeVersion: '1';
  walletAddress: WalletAddress;
  signature: Signature;
  /** EIP-712 digest of the envelope */
  proposalId: ProposalId;
  /** Payment transaction hash (the proposalId under simulated settlement) */
  ethereumTxHash: TransactionHash;
  /** Client time in ms (decimal string) */
  createdAt: string;
  /** Admission deadline in seconds (decimal string) */
  deadline: string;
  salt: `0x${string}`;
  message: string;
  contentType: string;
  organization: string;
  /** "" for the signer's own namespace */
  namespace: string;
  /** "" without a binary */
  mimeType: string;
  /** Binary whose SHA-256 and size are signed; sent as the multipart `file` part */
  binary?: BinaryUpload;
}

/**
 * Delete admitted with the signed EIP-712 envelope.
 */
export interface EnvelopeDeleteProposal {
  envelopeVersion: '1';
  walletAddress: WalletAddress;
  signature: Signature;
  /** EIP-712 digest of the envelope */
  proposalId: ProposalId;
  /** Payment transaction hash (the proposalId under simulated settlement) */
  ethereumTxHash: TransactionHash;
  /** Admission deadline in seconds (decimal string) */
  deadline: string;
  salt: `0x${string}`;
  contentPath: ContentPath;
  /** "" for the signer's own namespace */
  namespace: string;
}

/**
 * How writes and deletes are admitted: `envelope` (EIP-712, required by chain
 * modes), `legacy` (EIP-191, mock only) or `auto` (envelope whenever the
 * validator publishes `envelopeDomain`).
 */
export type AdmissionMode = 'auto' | 'envelope' | 'legacy';

// =============================================================================
// CLIENT REGISTRATION
// =============================================================================

/**
 * `POST /v1/register-client` request. Registration is member-local: register
 * on every member you may write through.
 */
export interface RegisterClientRequest {
  /** Wallet to register (defaults to the client's signer) */
  walletAddress?: WalletAddress;
  /** Client identifier (validator default: the wallet address) */
  clientId?: string;
  /** Client URL (validator default: wallet://<wallet>) */
  clientUrl?: string;
  /** "supply-chain" (default) or "enterprise" */
  clientType?: 'supply-chain' | 'enterprise';
}

/**
 * `POST /v1/register-client` response.
 */
export interface RegisterClientResponse {
  success: boolean;
  clientId: string;
  walletAddress: WalletAddress;
  clientType: string;
  message?: string;
}

/**
 * Result of registering on several members.
 */
export interface MemberRegistrationResult {
  /** True when every member accepted the registration */
  ok: boolean;
  /** One entry per member, in the order given */
  results: Array<{ endpoint: string; response: ApiResponse<RegisterClientResponse> }>;
}

/**
 * Delete proposal response
 */
export interface DeleteProposalResponse {
  /** Proposal ID */
  proposalId: string;
  /** Type */
  type?: 'DELETE';
  /** State */
  state?: 'PENDING' | 'VERIFIED' | 'COMMITTED' | 'REJECTED';
  /** Response message */
  message?: string;
  /** Payment transaction hash */
  ethereumTxHash?: TransactionHash;
  /** Tier */
  tier?: 'STANDARD' | 'EXPRESS' | 'PRIORITY';
  /** Timeout timestamp */
  timeoutTimestamp?: number;
  /** Wallet address */
  wallet?: WalletAddress;
  /** Content path */
  contentPath?: ContentPath;
  /** GC debt incurred */
  gcDebtIncurred?: string;
  /** Total GC debt */
  totalDebt?: string;
  /** Pending GC debt */
  pendingDebt?: string;
  /** Writes blocked flag */
  writesBlocked?: boolean;
  /** Error message if rejected */
  error?: string;
}

// =============================================================================
// STREAMING (SSE)
// =============================================================================

/**
 * SSE event types
 */
export type SSEEventType = 
  | 'content-created'
  | 'content-updated'
  | 'content-deleted'
  | 'binary-added'
  | 'epoch-finalized'
  | 'leader-changed'
  | 'heartbeat';

/**
 * SSE event from validator
 */
export interface SSEEvent<T = unknown> {
  /** Event type */
  type: SSEEventType;
  /** Event ID */
  id: string;
  /** Timestamp */
  timestamp: number;
  /** Event data */
  data: T;
}

/**
 * Content change event data
 */
export interface ContentChangeEvent {
  /** Path that changed */
  path: ContentPath;
  /** Author wallet */
  author: WalletAddress;
  /** Change type */
  changeType: 'created' | 'updated' | 'deleted';
  /** Commit index */
  commitIndex: number;
}

/**
 * Epoch finalized event data
 */
export interface EpochFinalizedEvent {
  /** Epoch number */
  epoch: number;
  /** Finalization timestamp */
  finalizedAt: number;
  /** Payments processed in this epoch */
  paymentsProcessed: number;
}

// =============================================================================
// VALIDATOR & CLUSTER
// =============================================================================

/**
 * Validator node information
 */
export interface ValidatorInfo {
  /** Validator ID */
  validatorId?: string;
  /** Validator URL */
  validatorUrl?: string;
  /** Status (READY, PROBATION, OFFLINE) */
  status?: 'READY' | 'PROBATION' | 'OFFLINE';
  /** Last seen timestamp (ms) */
  lastSeen?: number;
  /** Endpoint alias (compat) */
  endpoint?: string;
  /** Generic ID (compat) */
  id?: string;
}

/**
 * Cluster status
 */
export interface ClusterStatus {
  /** Consensus type */
  consensusType?: string;
  /** Current role */
  currentRole?: string;
  /** Is leader */
  isLeader?: boolean;
  /** Current leader URL */
  currentLeader?: string;
  /** Current epoch */
  currentEpoch?: number;
  /** Current term */
  currentTerm?: number;
  /** Reachable validators */
  reachableValidators?: number;
  /** Followers */
  allFollowers?: string[];
  /** Ethereum epoch */
  ethereumEpoch?: number;
  /** Allow additional fields */
  [key: string]: unknown;
}

/**
 * Proposal status from the validator API
 */
export interface ProposalStatus {
  /** Proposal ID */
  proposalId: string;
  /** Proposal kind */
  type?: 'WRITE' | 'DELETE';
  /** Lifecycle state */
  state?: 'PENDING' | 'VERIFIED' | 'COMMITTED' | 'REJECTED' | 'FAILED' | 'TIMED_OUT';
  /** Optional message */
  message?: string;
  /** Allow additional fields */
  [key: string]: unknown;
}

/**
 * Whether a validator settles payments on a chain or simulates them (mock).
 * Under `simulated` no payment is made and `ethereumTxHash` is the proposalId.
 */
export type Settlement = 'simulated' | 'chain';

/**
 * Validator blockchain/runtime config surface (`GET /v1/blockchain/config`)
 */
export interface BlockchainRuntimeConfig {
  /** Payment mode: mock, local, sepolia or mainnet */
  mode?: string;
  /** Network name */
  network?: string;
  /** Payment mode's chain id */
  chainId?: number;
  /** Payment contract address */
  contractAddress?: string;
  /** "simulated" (mock: no payment) or "chain" */
  settlement?: Settlement;
  /** Whether writes need a browser wallet (every mode except mock) */
  requiresMetaMask?: boolean;
  /** EIP-712 domain for signed admission envelopes (present once genesis exists) */
  envelopeDomain?: EnvelopeDomain;
  /** Public scheduler model */
  schedulerModel?: string;
  /** Operator toggle for premium direct release */
  priorityDirectReleaseEnabled?: boolean;
  /** Human-readable payment class semantics */
  paymentClasses?: Record<string, unknown>;
  /** Allow additional fields */
  [key: string]: unknown;
}

/**
 * Release-flow overview from the validator
 */
export interface ReleaseFlowSnapshot {
  /** Public scheduler model */
  schedulerModel?: string;
  /** Ordered release stages */
  stages?: string[];
  /** Allow additional fields */
  [key: string]: unknown;
}

// =============================================================================
// API RESPONSES
// =============================================================================

/**
 * Standard API response wrapper
 */
export interface ApiResponse<T> {
  /** Success flag */
  success: boolean;
  /** Response data */
  data?: T;
  /** Error information */
  error?: {
    code: string;
    message: string;
    details?: unknown;
  };
  /** Request metadata */
  meta?: {
    requestId: string;
    timestamp: number;
    duration: number;
  };
}

/**
 * Paginated response
 */
export interface PaginatedResponse<T> {
  /** Items in current page */
  items: T[];
  /** Total count */
  total: number;
  /** Current page (0-indexed) */
  page: number;
  /** Page size */
  pageSize: number;
  /** Has more pages */
  hasMore: boolean;
  /** Cursor for next page */
  nextCursor?: string;
}

// =============================================================================
// SDK CONFIGURATION
// =============================================================================

/**
 * Oak Chain SDK configuration
 */
export interface OakChainConfig {
  /** Validator endpoint URL (the member used for reads and writes) */
  endpoint: string;
  /**
   * Further member URLs of the same cluster. Used by registerOnAllMembers();
   * registration is member-local, so list every member you may write through.
   */
  members?: string[];
  /**
   * Validator token (`auth.token`), sent as `Authorization: Bearer <token>` on
   * every request. Every route except /health and /health/local requires it.
   */
  authToken?: string;
  /** Network (mainnet, sepolia, localhost) */
  network: 'mainnet' | 'sepolia' | 'localhost';
  /** Smart contract address */
  contractAddress?: WalletAddress;
  /** Request timeout in ms */
  timeout?: number;
  /** Retry configuration */
  retry?: {
    maxRetries: number;
    retryDelay: number;
  };
}

/**
 * SDK initialization options
 */
export interface OakChainOptions extends OakChainConfig {
  /** Wallet for signing (an ethers v6 Signer, or anything implementing {@link Signer}) */
  signer?: Signer;
  /** IPFS gateway URL */
  ipfsGateway?: string;
}
