/**
 * Oak Chain SDK - Client
 * 
 * HTTP client for interacting with Oak Chain validators.
 */

import type {
  OakChainConfig,
  OakChainOptions,
  ApiResponse,
  PaginatedResponse,
  ContentNode,
  ContentPath,
  WriteProposal,
  WriteProposalResponse,
  DeleteProposal,
  DeleteProposalResponse,
  ProposalId,
  ProposalStatus,
  ClusterStatus,
  BlockchainRuntimeConfig,
  ReleaseFlowSnapshot,
  ValidatorInfo,
  PaymentTier,
  PaymentTierConfig,
  WalletAddress,
  TransactionHash,
  EnvelopeDomain,
  EnvelopeWriteProposal,
  EnvelopeDeleteProposal,
  AdmissionMode,
  Settlement,
  BinaryUpload,
  RegisterClientRequest,
  RegisterClientResponse,
  MemberRegistrationResult,
} from '../types';
import {
  generateProposalId,
  parseEnvelopeDomain,
  signDeleteProposal,
  signEnvelopeDelete,
  signEnvelopeWrite,
  signWriteProposal,
} from '../signing';
import type { BinaryInput, EnvelopeDeleteParams, EnvelopeWriteParams, Signer } from '../signing';

/**
 * Pays for a proposal on chain and returns the payment transaction hash.
 * Called only when the validator reports `settlement: "chain"`.
 */
export type PaymentHandler = (proposal: {
  kind: 'write' | 'delete';
  proposalId: ProposalId;
  walletAddress: WalletAddress;
}) => Promise<TransactionHash>;

/** Options shared by {@link OakChainClient.writeContent} and {@link OakChainClient.deleteContent}. */
export interface SubmitOptions {
  /** auto (default): envelope when the validator publishes envelopeDomain */
  admission?: AdmissionMode;
  /** Signer for this call (default: the client's signer) */
  signer?: Signer;
  /** Payment for chain settlement; never called when settlement is simulated */
  pay?: PaymentHandler;
  /** Payment tx hash already made for this proposal (chain settlement only) */
  ethereumTxHash?: TransactionHash;
}

/** What {@link OakChainClient.getAdmissionContext} learns from the validator. */
export interface AdmissionContext {
  settlement: Settlement;
  envelopeDomain: EnvelopeDomain | null;
  requiresMetaMask?: boolean;
}

type Submitted<T> = ApiResponse<T> & { proposalId?: ProposalId };

/**
 * Default configuration
 */
const DEFAULT_CONFIG: Partial<OakChainConfig> = {
  timeout: 30000,
  retry: {
    maxRetries: 3,
    retryDelay: 1000,
  },
};

/**
 * Network configurations
 */
const NETWORK_CONFIGS: Record<string, Partial<OakChainConfig>> = {
  mainnet: {
    endpoint: 'https://validators.oak-chain.io',
    contractAddress: '0x0000000000000000000000000000000000000000' as WalletAddress, // TBD
  },
  sepolia: {
    endpoint: 'https://sepolia.validators.oak-chain.io',
    contractAddress: '0x0000000000000000000000000000000000000000' as WalletAddress, // TBD
  },
  localhost: {
    endpoint: 'http://localhost:8090',
  },
};

/**
 * Oak Chain Client
 * 
 * Main client for interacting with Oak Chain validators.
 */
export class OakChainClient {
  private config: OakChainOptions;
  private admissionContext: AdmissionContext | null = null;

  constructor(options: OakChainOptions) {
    const networkConfig = NETWORK_CONFIGS[options.network] || {};
    
    this.config = {
      ...DEFAULT_CONFIG,
      ...networkConfig,
      ...options,
    } as OakChainOptions;
  }

  /**
   * Resolved validator endpoint
   */
  get endpoint(): string {
    return this.config.endpoint;
  }

  // ===========================================================================
  // CONTENT OPERATIONS
  // ===========================================================================

  /**
   * Read content from Oak Chain
   */
  async readContent(path: ContentPath): Promise<ApiResponse<ContentNode>> {
    return this.request<ContentNode>('GET', '/api/explore', {
      params: { path },
    });
  }

  /**
   * Read content with children
   */
  async readContentTree(
    path: ContentPath,
    depth: number = 1
  ): Promise<ApiResponse<ContentNode>> {
    void depth;
    return this.request<ContentNode>('GET', '/api/explore', {
      params: { path },
    });
  }

  /**
   * List children of a path
   */
  async listChildren(
    path: ContentPath,
    page: number = 0,
    pageSize: number = 100
  ): Promise<ApiResponse<PaginatedResponse<ContentNode>>> {
    void path;
    void page;
    void pageSize;
    return {
      success: false,
      error: {
        code: 'NOT_SUPPORTED',
        message: 'listChildren is not supported by the validator API (use /api/explore).',
      },
    };
  }

  /**
   * Check if path exists
   */
  async exists(path: ContentPath): Promise<boolean> {
    try {
      const response = await this.request<unknown>('GET', '/api/explore', {
        params: { path },
      });
      return response.success;
    } catch {
      return false;
    }
  }

  // ===========================================================================
  // WRITE OPERATIONS
  // ===========================================================================

  /**
   * Propose a write to Oak Chain
   * 
   * Requires payment transaction hash from smart contract.
   */
  async proposeWrite(
    proposal: WriteProposal | EnvelopeWriteProposal
  ): Promise<ApiResponse<WriteProposalResponse>> {
    if (typeof proposal.message !== 'string' || proposal.message.length === 0) {
      return {
        success: false,
        error: { code: 'MESSAGE_REQUIRED', message: 'message is required and must be a non-empty string' },
      };
    }
    const { binary, ...fields } = proposal;
    if (binary) {
      return this.request<WriteProposalResponse>('POST', '/v1/propose-write', {
        body: toMultipart(fields, binary),
      });
    }
    return this.requestForm<WriteProposalResponse>('POST', '/v1/propose-write', fields);
  }

  /**
   * Propose a delete to Oak Chain
   * 
   * Only the content owner (wallet) can delete.
   * Chain-backed delete still depends on runtime and contract parity.
   */
  async proposeDelete(
    proposal: DeleteProposal | EnvelopeDeleteProposal
  ): Promise<ApiResponse<DeleteProposalResponse>> {
    return this.requestForm<DeleteProposalResponse>('POST', '/v1/propose-delete', proposal);
  }

  /**
   * Sign and submit a write the way the validator admits it.
   *
   * - Admission: an EIP-712 envelope when the validator publishes
   *   `envelopeDomain` (always in chain modes), else the legacy EIP-191 form.
   * - Settlement: under `simulated` no payment is made and `ethereumTxHash`
   *   is the proposalId; under `chain` the payment comes from
   *   `options.ethereumTxHash` or `options.pay(proposal)`.
   *
   * The wallet must be registered on the member that admits the write (see
   * {@link registerOnAllMembers}).
   */
  async writeContent(
    params: Omit<EnvelopeWriteParams, 'ethereumTxHash'>,
    options: SubmitOptions = {}
  ): Promise<Submitted<WriteProposalResponse>> {
    if (typeof params.message !== 'string' || params.message.length === 0) {
      return failure('MESSAGE_REQUIRED', 'message is required and must be a non-empty string');
    }
    const signer = options.signer ?? this.config.signer;
    if (!signer) return failure('SIGNER_REQUIRED', 'writeContent needs a signer (client option or options.signer)');

    const prepared = await this.prepare(options);
    if ('error' in prepared) return prepared.error;
    const { context, useEnvelope } = prepared;

    let proposal: WriteProposal | EnvelopeWriteProposal;
    try {
      if (useEnvelope) {
        proposal = await signEnvelopeWrite(signer, context.envelopeDomain as EnvelopeDomain, {
          ...params,
          ethereumTxHash: undefined,
        });
      } else {
        const proposalId = generateProposalId();
        const legacy = await signWriteProposal(signer, {
          proposalId,
          message: params.message,
          contentType: params.contentType,
          organization: params.organization,
          namespace: params.namespace,
          ethereumTxHash: proposalId as TransactionHash,
        });
        const binary = params.binary === undefined ? undefined : await toUpload(params.binary, params.mimeType, params.filename);
        proposal = binary ? { ...legacy, binary } : legacy;
      }
    } catch (error) {
      return failure('SIGNING_FAILED', (error as Error).message);
    }

    const txHash = await this.settle(context.settlement, 'write', proposal, options);
    if (typeof txHash !== 'string') return { ...txHash, proposalId: proposal.proposalId };
    proposal.ethereumTxHash = txHash;
    return { ...(await this.proposeWrite(proposal)), proposalId: proposal.proposalId };
  }

  /**
   * Sign and submit a delete; admission and settlement as {@link writeContent}.
   */
  async deleteContent(
    params: Omit<EnvelopeDeleteParams, 'ethereumTxHash'>,
    options: SubmitOptions = {}
  ): Promise<Submitted<DeleteProposalResponse>> {
    const signer = options.signer ?? this.config.signer;
    if (!signer) return failure('SIGNER_REQUIRED', 'deleteContent needs a signer (client option or options.signer)');

    const prepared = await this.prepare(options);
    if ('error' in prepared) return prepared.error;
    const { context, useEnvelope } = prepared;

    let proposal: DeleteProposal | EnvelopeDeleteProposal;
    try {
      if (useEnvelope) {
        proposal = await signEnvelopeDelete(signer, context.envelopeDomain as EnvelopeDomain, {
          ...params,
          ethereumTxHash: undefined,
        });
      } else {
        const proposalId = generateProposalId();
        proposal = await signDeleteProposal(signer, {
          proposalId,
          contentPath: params.contentPath,
          namespace: params.namespace,
          ethereumTxHash: proposalId as TransactionHash,
        });
      }
    } catch (error) {
      return failure('SIGNING_FAILED', (error as Error).message);
    }

    const txHash = await this.settle(context.settlement, 'delete', proposal, options);
    if (typeof txHash !== 'string') return { ...txHash, proposalId: proposal.proposalId };
    proposal.ethereumTxHash = txHash;
    return { ...(await this.proposeDelete(proposal)), proposalId: proposal.proposalId };
  }

  /**
   * Settlement mode and envelope domain of the validator, read once from
   * `GET /v1/blockchain/config` and cached (pass refresh to re-read, e.g.
   * after genesis).
   */
  async getAdmissionContext(refresh = false): Promise<ApiResponse<AdmissionContext>> {
    if (!refresh && this.admissionContext) return { success: true, data: this.admissionContext };
    const response = await this.getBlockchainConfig();
    if (!response.success || !response.data) return response as ApiResponse<AdmissionContext>;
    const config = response.data;
    let envelopeDomain: EnvelopeDomain | null;
    try {
      envelopeDomain = parseEnvelopeDomain(config);
    } catch (error) {
      return failure('INVALID_ENVELOPE_DOMAIN', (error as Error).message);
    }
    const settlement: Settlement = config.settlement === 'simulated' || config.settlement === 'chain'
      ? config.settlement
      : (config.mode === 'mock' ? 'simulated' : 'chain');
    this.admissionContext = { settlement, envelopeDomain, requiresMetaMask: config.requiresMetaMask };
    return { success: true, data: this.admissionContext };
  }

  // ===========================================================================
  // REGISTRATION
  // ===========================================================================

  /**
   * Register a wallet on one member (`POST /v1/register-client`); default the
   * client's endpoint. Writes and deletes are admitted only for wallets
   * registered on the member that admits them.
   */
  async registerClient(
    params: RegisterClientRequest = {},
    endpoint: string = this.config.endpoint
  ): Promise<ApiResponse<RegisterClientResponse>> {
    const walletAddress = params.walletAddress ?? (await this.config.signer?.getAddress()) as WalletAddress | undefined;
    if (!walletAddress) {
      return failure('WALLET_REQUIRED', 'registerClient needs walletAddress or a client signer');
    }
    return this.request<RegisterClientResponse>('POST', '/v1/register-client', {
      baseUrl: endpoint,
      body: { ...params, walletAddress },
    });
  }

  /**
   * Register a wallet on every member: the given endpoints, or the client's
   * endpoint plus `members`. Registration is member-local, and a write may be
   * admitted by whichever member leads, so register everywhere you may write
   * through.
   */
  async registerOnAllMembers(
    params: RegisterClientRequest = {},
    endpoints: string[] = this.memberEndpoints()
  ): Promise<MemberRegistrationResult> {
    const walletAddress = params.walletAddress ?? (await this.config.signer?.getAddress()) as WalletAddress | undefined;
    const unique = [...new Set(endpoints.map(normalizeBase))];
    const results = await Promise.all(unique.map(async (endpoint) => ({
      endpoint,
      response: await this.registerClient({ ...params, walletAddress }, endpoint),
    })));
    return { ok: results.length > 0 && results.every((result) => result.response.success), results };
  }

  /**
   * The client's endpoint followed by the configured members, de-duplicated.
   */
  memberEndpoints(): string[] {
    return [...new Set([this.config.endpoint, ...(this.config.members ?? [])].map(normalizeBase))];
  }

  /**
   * Fetch proposal status
   */
  async getProposalStatus(proposalId: ProposalId): Promise<ApiResponse<ProposalStatus>> {
    return this.request<ProposalStatus>('GET', `/v1/proposals/${proposalId}/status`);
  }

  /**
   * Fetch validator blockchain/runtime config
   */
  async getBlockchainConfig(): Promise<ApiResponse<BlockchainRuntimeConfig>> {
    return this.request<BlockchainRuntimeConfig>('GET', '/v1/blockchain/config');
  }

  /**
   * Fetch public release-flow description
   */
  async getReleaseFlow(): Promise<ApiResponse<ReleaseFlowSnapshot>> {
    return this.request<ReleaseFlowSnapshot>('GET', '/v1/proposals/release-flow');
  }

  // ===========================================================================
  // PAYMENT OPERATIONS
  // ===========================================================================

  /**
   * Deprecated compatibility shim.
   *
   * Oak Chain no longer exposes payment tiers as public latency buckets.
   */
  async getPaymentTiers(): Promise<ApiResponse<PaymentTierConfig[]>> {
    return {
      success: false,
      error: {
        code: 'DEPRECATED_SURFACE',
        message: 'Oak Chain no longer exposes /v1/payment/tiers as a public latency surface. Use getBlockchainConfig() and getReleaseFlow() instead.',
      },
    };
  }

  /**
   * Deprecated compatibility shim.
   *
   * Proposal tracking should use proposalId plus proposal status.
   */
  async verifyPayment(txHash: TransactionHash): Promise<ApiResponse<{
    verified: boolean;
    tier: PaymentTier;
    wallet: WalletAddress;
    expiresAt: number;
  }>> {
    void txHash;
    return {
      success: false,
      error: {
        code: 'DEPRECATED_SURFACE',
        message: 'Validator payment verification is no longer exposed via /v1/payment/verify. Track proposalId with getProposalStatus() and use on-chain transaction status separately.',
      },
    };
  }

  // ===========================================================================
  // CLUSTER OPERATIONS
  // ===========================================================================

  /**
   * Get cluster status
   */
  async getClusterStatus(): Promise<ApiResponse<ClusterStatus>> {
    return this.request<ClusterStatus>('GET', '/v1/consensus/status');
  }

  /**
   * Get validator list
   */
  async getValidators(): Promise<ApiResponse<ValidatorInfo[]>> {
    return this.request<ValidatorInfo[]>('GET', '/v1/peers');
  }

  /**
   * Get current leader
   */
  async getLeader(): Promise<ApiResponse<ValidatorInfo | null>> {
    const status = await this.request<ClusterStatus>('GET', '/v1/consensus/status');
    if (!status.success) {
      return status as ApiResponse<ValidatorInfo | null>;
    }
    const leaderUrl = status.data?.currentLeader;
    return {
      success: true,
      data: leaderUrl
        ? {
            id: 'leader',
            endpoint: leaderUrl,
            status: 'READY',
          }
        : null,
    };
  }

  /**
   * Health check
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await this.request<{ status: string }>('GET', '/health');
      const status = String(response.data?.status ?? '').toUpperCase();
      return response.success && (status === 'UP' || status === 'OK');
    } catch {
      return false;
    }
  }

  // ===========================================================================
  // INTERNAL
  // ===========================================================================

  private async prepare(
    options: SubmitOptions
  ): Promise<{ context: AdmissionContext; useEnvelope: boolean } | { error: ApiResponse<never> }> {
    const contextResponse = await this.getAdmissionContext();
    if (!contextResponse.success || !contextResponse.data) {
      return { error: contextResponse as ApiResponse<never> };
    }
    const context = contextResponse.data;
    const admission = options.admission ?? 'auto';
    if (admission === 'envelope' || (admission === 'auto' && context.settlement === 'chain')) {
      if (!context.envelopeDomain) {
        return {
          error: failure('ENVELOPE_DOMAIN_UNAVAILABLE',
            'The validator publishes no envelopeDomain (genesis pending, or a validator without signed admission); chain settlement admits only envelopes.'),
        };
      }
      return { context, useEnvelope: true };
    }
    return { context, useEnvelope: admission === 'auto' && context.envelopeDomain !== null };
  }

  private async settle(
    settlement: Settlement,
    kind: 'write' | 'delete',
    proposal: { proposalId: ProposalId; walletAddress: WalletAddress },
    options: SubmitOptions
  ): Promise<TransactionHash | ApiResponse<never>> {
    if (settlement === 'simulated') {
      // No payment exists: the simulated settlement's tx hash is the proposalId.
      return proposal.proposalId as TransactionHash;
    }
    if (options.ethereumTxHash) return options.ethereumTxHash;
    if (!options.pay) {
      return failure('PAYMENT_REQUIRED',
        'The validator settles on chain: pass options.pay (called with the proposalId) or options.ethereumTxHash.');
    }
    try {
      return await options.pay({ kind, proposalId: proposal.proposalId, walletAddress: proposal.walletAddress });
    } catch (error) {
      return failure('PAYMENT_FAILED', (error as Error).message);
    }
  }

  /** Origins that may receive the token on a redirect: the endpoint, the members and the request's own. */
  private trustedOrigins(requestUrl: URL): Set<string> {
    const origins = new Set<string>([requestUrl.origin]);
    for (const endpoint of this.memberEndpoints()) {
      try {
        origins.add(new URL(endpoint).origin);
      } catch {
        // not a URL: never trusted
      }
    }
    return origins;
  }

  /**
   * Make HTTP request to validator
   */
  private async request<T>(
    method: string,
    path: string,
    options: {
      params?: Record<string, string>;
      body?: unknown;
      headers?: Record<string, string>;
      baseUrl?: string;
    } = {}
  ): Promise<ApiResponse<T>> {
    const url = new URL(path, options.baseUrl ?? this.config.endpoint);
    
    if (options.params) {
      Object.entries(options.params).forEach(([key, value]) => {
        url.searchParams.set(key, value);
      });
    }

    const isFormData = typeof FormData !== 'undefined' && options.body instanceof FormData;
    const headers: Record<string, string> = {
      // multipart: fetch sets Content-Type with the boundary
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
      'Accept': 'application/json',
      ...options.headers,
    };
    if (this.config.authToken) {
      headers['Authorization'] = `Bearer ${this.config.authToken}`;
    }

    const fetchOptions: RequestInit = {
      method,
      headers,
      // Followed below: fetch drops Authorization on a cross-origin redirect,
      // and a non-leader answers writes with 307 to the leader.
      redirect: 'manual',
      signal: AbortSignal.timeout(this.config.timeout || 30000),
    };

    if (options.body && method !== 'GET' && method !== 'HEAD') {
      const contentType = headers['Content-Type'];
      if (isFormData) {
        fetchOptions.body = options.body as FormData;
      } else if (contentType === 'application/x-www-form-urlencoded') {
        if (options.body instanceof URLSearchParams) {
          fetchOptions.body = options.body.toString();
        } else if (typeof options.body === 'string') {
          fetchOptions.body = options.body;
        } else {
          const params = new URLSearchParams();
          Object.entries(options.body as Record<string, unknown>).forEach(([key, value]) => {
            if (value === undefined || value === null) {
              return;
            }
            params.set(key, String(value));
          });
          fetchOptions.body = params.toString();
        }
      } else {
        fetchOptions.body = JSON.stringify(options.body);
      }
    }

    let lastError: Error | null = null;
    const maxRetries = this.config.retry?.maxRetries || 3;
    const retryDelay = this.config.retry?.retryDelay || 1000;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const response = await fetchFollowingRedirects(url.toString(), fetchOptions, this.trustedOrigins(url));
        
        if (!response.ok) {
          const errorBody = await response.json().catch(() => ({}));
          const errorMessage = (errorBody as { error?: unknown; message?: unknown }).error
            ?? (errorBody as { message?: unknown }).message;
          return {
            success: false,
            error: {
              code: `HTTP_${response.status}`,
              message: typeof errorMessage === 'string' ? errorMessage : response.statusText,
              details: errorBody,
            },
          };
        }

        // HEAD requests don't have body
        if (method === 'HEAD') {
          return { success: true };
        }

        const data = await response.json();
        return {
          success: true,
          data: data as T,
        };
      } catch (error) {
        lastError = error as Error;
        
        // Don't retry on abort
        if (error instanceof DOMException && error.name === 'AbortError') {
          break;
        }

        // Wait before retry
        if (attempt < maxRetries) {
          await new Promise(resolve => setTimeout(resolve, retryDelay * (attempt + 1)));
        }
      }
    }

    return {
      success: false,
      error: {
        code: 'REQUEST_FAILED',
        message: lastError?.message || 'Request failed after retries',
      },
    };
  }

  /**
   * Make form-encoded request to validator
   */
  private async requestForm<T>(
    method: string,
    path: string,
    body: Record<string, unknown> | object
  ): Promise<ApiResponse<T>> {
    return this.request<T>(method, path, {
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
      },
    });
  }

  /**
   * Get current configuration
   */
  getConfig(): OakChainConfig {
    return { ...this.config };
  }
}

const MAX_REDIRECTS = 5;

/**
 * fetch with redirects followed here rather than by fetch, so the
 * Authorization header and the body go to the leader too. The token is kept
 * only for trusted origins (the configured endpoint and members); anywhere
 * else it is dropped, as fetch itself would. 303 becomes a GET. In browsers a
 * manual redirect is opaque; then fetch follows it itself.
 */
async function fetchFollowingRedirects(url: string, init: RequestInit, trusted: Set<string>): Promise<Response> {
  let target = url;
  let request = init;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const response = await fetch(target, request);
    if (response.type === 'opaqueredirect') {
      return fetch(target, { ...request, redirect: 'follow' });
    }
    const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
    if (!location) return response;
    target = new URL(location, target).toString();
    if (!trusted.has(new URL(target).origin)) {
      const headers = { ...(request.headers as Record<string, string>) };
      delete headers['Authorization'];
      request = { ...request, headers };
    }
    if (response.status === 303) {
      request = { ...request, method: 'GET', body: undefined };
    }
  }
  throw new Error(`Too many redirects (more than ${MAX_REDIRECTS})`);
}

function failure(code: string, message: string): ApiResponse<never> {
  return { success: false, error: { code, message } };
}

function normalizeBase(endpoint: string): string {
  return endpoint.replace(/\/+$/, '');
}

async function toUpload(binary: BinaryInput, mimeType?: string, filename?: string): Promise<BinaryUpload> {
  const data = binary instanceof Uint8Array
    ? binary
    : binary instanceof ArrayBuffer ? new Uint8Array(binary) : new Uint8Array(await binary.arrayBuffer());
  return { data, mimeType: mimeType || 'application/octet-stream', filename };
}

/**
 * multipart/form-data body: every field (empty strings included, since the
 * envelope signs them) plus the binary as the `file` part.
 */
function toMultipart(fields: Record<string, unknown>, binary: BinaryUpload): FormData {
  const body = new FormData();
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    body.append(name, String(value));
  }
  body.append('file', new Blob([new Uint8Array(binary.data)], { type: binary.mimeType }), binary.filename ?? 'upload.bin');
  return body;
}

/**
 * Create Oak Chain client
 */
export function createClient(options: OakChainOptions): OakChainClient {
  return new OakChainClient(options);
}
