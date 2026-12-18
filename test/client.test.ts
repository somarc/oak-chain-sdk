import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Wallet } from 'ethers';

import { OakChainClient } from '../src/client';
import { envelopeDigest, keccakText } from '../src/signing';
import type { EnvelopeDomain } from '../src/types';

// Public, well-known test key (hardhat #0). Never used against a live validator: fetch is mocked.
const wallet = new Wallet('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
const WALLET = wallet.address.toLowerCase();
const TOKEN = 'test-validator-token';
const LEADER = 'http://validator-b.test';
const A = 'http://validator-a.test';
const MOCK_DOMAIN: EnvelopeDomain = { name: 'Oak Chain', version: '1', salt: `0x${'24'.repeat(32)}` };
const CHAIN_DOMAIN: EnvelopeDomain = { name: 'Oak Chain', version: '1', chainId: 11155111, salt: `0x${'24'.repeat(32)}` };

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

type Route = (call: Call) => Response | undefined;

let calls: Call[];
let routes: Route[];

const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

function blockchainConfig(config: Record<string, unknown>): Route {
  return (call) => (call.url.endsWith('/v1/blockchain/config') ? json(config) : undefined);
}

const accept: Route = (call) => {
  if (call.url.includes('/v1/propose-')) return json({ proposalId: 'x', state: 'PENDING' }, 202);
  if (call.url.endsWith('/v1/register-client')) return json({ success: true, clientId: WALLET, walletAddress: WALLET, clientType: 'supply-chain' });
  return undefined;
};

beforeEach(() => {
  calls = [];
  routes = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const call: Call = {
      url: String(input),
      method: init.method ?? 'GET',
      headers: { ...(init.headers as Record<string, string>) },
      body: init.body,
    };
    calls.push(call);
    for (const route of routes) {
      const response = route(call);
      if (response) return response;
    }
    return json({ error: 'not mocked' }, 404);
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function client(extra: Partial<ConstructorParameters<typeof OakChainClient>[0]> = {}): OakChainClient {
  return new OakChainClient({ endpoint: A, network: 'localhost', authToken: TOKEN, signer: wallet, retry: { maxRetries: 0, retryDelay: 1 }, ...extra });
}

const form = (call: Call): Record<string, string> => Object.fromEntries(new URLSearchParams(String(call.body)));
const posts = (): Call[] => calls.filter((call) => call.method === 'POST' && call.url.includes('/v1/propose-'));

describe('validator token', () => {
  it('is sent as Authorization: Bearer on reads, writes and registration', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept,
      (call) => (call.url.endsWith('/v1/consensus/status') ? json({ isLeader: true }) : undefined));
    const oak = client();
    await oak.getClusterStatus();
    await oak.registerClient();
    await oak.writeContent({ message: 'hello' });
    expect(calls.length).toBe(4);
    for (const call of calls) expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('is omitted when no token is configured', async () => {
    routes.push((call) => (call.url.endsWith('/health') ? json({ status: 'UP' }) : undefined));
    expect(await client({ authToken: undefined }).healthCheck()).toBe(true);
    expect(calls[0]!.headers.Authorization).toBeUndefined();
  });

  it('follows a leader redirect itself, keeping the token and the body', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }),
      (call) => (call.url === `${A}/v1/propose-write`
        ? json({ code: 'wrong_leader', redirectUrl: `${LEADER}/v1/propose-write` }, 307, { Location: `${LEADER}/v1/propose-write` })
        : undefined),
      accept);
    const result = await client({ members: [LEADER] }).writeContent({ message: 'redirected' });
    expect(result.success).toBe(true);
    const [first, second] = posts();
    expect(second!.url).toBe(`${LEADER}/v1/propose-write`);
    expect(second!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(second!.body).toBe(first!.body);
    expect((globalThis.fetch as ReturnType<typeof vi.fn>).mock.calls[1]![1].redirect).toBe('manual');
  });

  it('drops the token on a redirect to an origin that is not a configured member', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }),
      (call) => (call.url === `${A}/v1/propose-write`
        ? json({ code: 'wrong_leader' }, 307, { Location: 'http://elsewhere.test/v1/propose-write' })
        : undefined),
      accept);
    await client({ members: [LEADER] }).writeContent({ message: 'redirected' });
    const [first, second] = posts();
    expect(first!.headers.Authorization).toBe(`Bearer ${TOKEN}`);
    expect(second!.url).toBe('http://elsewhere.test/v1/propose-write');
    expect(second!.headers.Authorization).toBeUndefined();
  });
});

describe('healthCheck', () => {
  it('reads the validator status "UP"', async () => {
    routes.push((call) => (call.url.endsWith('/health') ? json({ status: 'UP', clusterHealthy: true }) : undefined));
    expect(await client().healthCheck()).toBe(true);
  });

  it('is false when unhealthy', async () => {
    routes.push((call) => (call.url.endsWith('/health') ? json({ status: 'UNHEALTHY' }) : undefined));
    expect(await client().healthCheck()).toBe(false);
  });
});

describe('registration', () => {
  it('registers the signer wallet with a JSON body', async () => {
    routes.push(accept);
    const result = await client().registerClient({ clientType: 'enterprise' });
    expect(result.success).toBe(true);
    expect(calls[0]!.url).toBe(`${A}/v1/register-client`);
    expect(calls[0]!.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(calls[0]!.body))).toEqual({ clientType: 'enterprise', walletAddress: wallet.address });
  });

  it('needs a wallet', async () => {
    const result = await client({ signer: undefined }).registerClient();
    expect(result.error?.code).toBe('WALLET_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  it('registers on the endpoint and every member, once each', async () => {
    routes.push(accept);
    const oak = client({ members: [`${A}/`, LEADER, 'http://validator-c.test'] });
    const result = await oak.registerOnAllMembers({ walletAddress: WALLET as `0x${string}` });
    expect(result.ok).toBe(true);
    expect(result.results.map((r) => r.endpoint)).toEqual([A, LEADER, 'http://validator-c.test']);
    expect(calls.map((call) => call.url).sort()).toEqual([
      `${A}/v1/register-client`, `${LEADER}/v1/register-client`, 'http://validator-c.test/v1/register-client',
    ]);
    for (const call of calls) expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('reports a member that refuses', async () => {
    routes.push((call) => (call.url.startsWith(LEADER) ? json({ error: 'nope' }, 500) : undefined), accept);
    const result = await client({ members: [LEADER] }).registerOnAllMembers();
    expect(result.ok).toBe(false);
    expect(result.results[1]!.response.error).toMatchObject({ code: 'HTTP_500', message: 'nope' });
  });
});

describe('writeContent / deleteContent', () => {
  it('signs an envelope when the validator publishes envelopeDomain (simulated: no payment)', async () => {
    routes.push(blockchainConfig({ mode: 'mock', settlement: 'simulated', requiresMetaMask: false, envelopeDomain: MOCK_DOMAIN }), accept);
    const pay = vi.fn();
    const result = await client().writeContent({ message: 'hello oak', organization: 'acme' }, { pay });

    expect(pay).not.toHaveBeenCalled();
    const fields = form(posts()[0]!);
    expect(Object.keys(fields).sort()).toEqual([
      'contentType', 'createdAt', 'deadline', 'envelopeVersion', 'ethereumTxHash', 'message', 'mimeType',
      'namespace', 'organization', 'proposalId', 'salt', 'signature', 'walletAddress',
    ]);
    expect(fields).toMatchObject({ envelopeVersion: '1', walletAddress: WALLET, message: 'hello oak', organization: 'acme', namespace: '', mimeType: '' });
    expect(fields.ethereumTxHash).toBe(fields.proposalId);
    expect(result.proposalId).toBe(fields.proposalId);
    const digest = envelopeDigest(MOCK_DOMAIN, 'OakWrite', {
      wallet: WALLET as `0x${string}`, namespace: '', organization: 'acme', contentType: 'page', messageHash: keccakText('hello oak'),
      binarySha256: `0x${'00'.repeat(32)}`, binarySize: 0, mimeType: '', createdAt: Number(fields.createdAt),
      deadline: Number(fields.deadline), salt: fields.salt as `0x${string}`,
    });
    expect(fields.proposalId).toBe(digest);
  });

  it('reads the config once', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept);
    const oak = client();
    await oak.writeContent({ message: 'one' });
    await oak.writeContent({ message: 'two' });
    expect(calls.filter((call) => call.url.endsWith('/v1/blockchain/config'))).toHaveLength(1);
  });

  it('falls back to the legacy EIP-191 form when no envelopeDomain is published (mock)', async () => {
    routes.push(blockchainConfig({ mode: 'mock', settlement: 'simulated' }), accept);
    const signMessage = vi.spyOn(wallet, 'signMessage');
    try {
      await client().writeContent({ message: 'legacy text' });
      expect(signMessage).toHaveBeenCalledWith('legacy text');
    } finally {
      signMessage.mockRestore();
    }
    const fields = form(posts()[0]!);
    expect(fields.envelopeVersion).toBeUndefined();
    expect(fields.proposalId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(fields.ethereumTxHash).toBe(fields.proposalId);
    expect(fields.message).toBe('legacy text');
  });

  it('uses the legacy form when asked, even with a domain', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept);
    await client().writeContent({ message: 'x' }, { admission: 'legacy' });
    expect(form(posts()[0]!).envelopeVersion).toBeUndefined();
  });

  it('never sends removed fields', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept);
    await client().writeContent({ message: 'x' });
    await client().writeContent({ message: 'x' }, { admission: 'legacy' });
    for (const call of posts()) {
      const fields = form(call);
      for (const removed of ['ipfsCid', 'intentToken', 'paymentTier']) expect(fields[removed]).toBeUndefined();
    }
  });

  it('refuses an empty message before any request', async () => {
    const result = await client().writeContent({ message: '' });
    expect(result.error?.code).toBe('MESSAGE_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  it('proposeWrite refuses an empty message too', async () => {
    const result = await client().proposeWrite({ message: '' } as never);
    expect(result.error?.code).toBe('MESSAGE_REQUIRED');
    expect(calls).toHaveLength(0);
  });

  it('pays under chain settlement, with the envelope digest as proposalId', async () => {
    routes.push(blockchainConfig({ mode: 'sepolia', settlement: 'chain', requiresMetaMask: true, envelopeDomain: CHAIN_DOMAIN }), accept);
    const txHash = `0x${'cd'.repeat(32)}` as const;
    const pay = vi.fn(async () => txHash);
    const result = await client().writeContent({ message: 'paid' }, { pay });
    const fields = form(posts()[0]!);
    expect(pay).toHaveBeenCalledWith({ kind: 'write', proposalId: fields.proposalId, walletAddress: WALLET });
    expect(fields.ethereumTxHash).toBe(txHash);
    expect(fields.envelopeVersion).toBe('1');
    expect(result.proposalId).toBe(fields.proposalId);
  });

  it('accepts a tx hash already paid under chain settlement', async () => {
    routes.push(blockchainConfig({ settlement: 'chain', envelopeDomain: CHAIN_DOMAIN }), accept);
    const txHash = `0x${'ef'.repeat(32)}` as const;
    await client().deleteContent({ contentPath: '/oak-chain/x' }, { ethereumTxHash: txHash });
    expect(form(posts()[0]!).ethereumTxHash).toBe(txHash);
  });

  it('does not submit under chain settlement without a payment', async () => {
    routes.push(blockchainConfig({ settlement: 'chain', envelopeDomain: CHAIN_DOMAIN }), accept);
    const result = await client().writeContent({ message: 'unpaid' });
    expect(result.error?.code).toBe('PAYMENT_REQUIRED');
    expect(result.proposalId).toMatch(/^0x[0-9a-f]{64}$/);
    expect(posts()).toHaveLength(0);
  });

  it('refuses chain settlement without an envelope domain (no legacy fallback)', async () => {
    routes.push(blockchainConfig({ mode: 'sepolia', settlement: 'chain' }), accept);
    const result = await client().writeContent({ message: 'x' }, { pay: vi.fn() });
    expect(result.error?.code).toBe('ENVELOPE_DOMAIN_UNAVAILABLE');
    expect(posts()).toHaveLength(0);
  });

  it('infers settlement from mode on validators that do not report it', async () => {
    routes.push(blockchainConfig({ mode: 'mock', envelopeDomain: MOCK_DOMAIN }), accept);
    const pay = vi.fn();
    await client().writeContent({ message: 'x' }, { pay });
    expect(pay).not.toHaveBeenCalled();
    expect(posts()).toHaveLength(1);
  });

  it('sends a binary as the multipart file part with the signed fields', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept);
    const bytes = new TextEncoder().encode('binary payload');
    await client().writeContent({ message: 'with file', contentType: 'file', binary: bytes, mimeType: 'text/plain', filename: 'a.txt' });
    const call = posts()[0]!;
    expect(call.body).toBeInstanceOf(FormData);
    expect(call.headers['Content-Type']).toBeUndefined();
    const body = call.body as FormData;
    expect(body.get('mimeType')).toBe('text/plain');
    expect(body.get('namespace')).toBe('');
    expect(body.get('binaryData')).toBeNull();
    const file = body.get('file') as File;
    expect(file.name).toBe('a.txt');
    expect(new Uint8Array(await file.arrayBuffer())).toEqual(bytes);
  });

  it('signs an envelope delete', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }), accept);
    const result = await client().deleteContent({ contentPath: '/oak-chain/f3/9f/d6/0xabc/acme/content/page-1' });
    const fields = form(posts()[0]!);
    expect(posts()[0]!.url).toBe(`${A}/v1/propose-delete`);
    expect(Object.keys(fields).sort()).toEqual([
      'contentPath', 'deadline', 'envelopeVersion', 'ethereumTxHash', 'namespace', 'proposalId', 'salt', 'signature', 'walletAddress',
    ]);
    expect(fields.ethereumTxHash).toBe(fields.proposalId);
    expect(result.proposalId).toBe(fields.proposalId);
  });

  it('surfaces validator refusals with their code', async () => {
    routes.push(blockchainConfig({ settlement: 'simulated', envelopeDomain: MOCK_DOMAIN }),
      (call) => (call.url.includes('/v1/propose-write')
        ? json({ code: 'wallet_not_registered', error: 'Wallet not registered' }, 403)
        : undefined));
    const result = await client().writeContent({ message: 'x' });
    expect(result.success).toBe(false);
    expect(result.error).toMatchObject({ code: 'HTTP_403', message: 'Wallet not registered' });
    expect((result.error?.details as { code: string }).code).toBe('wallet_not_registered');
  });
});
