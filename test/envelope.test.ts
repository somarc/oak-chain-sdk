import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { Wallet, TypedDataEncoder, keccak256 as ethersKeccak, randomBytes, hexlify, verifyTypedData } from 'ethers';

import {
  domainSeparator,
  envelopeDigest,
  hashStruct,
  keccak256,
  parseEnvelopeDomain,
  signEnvelopeDelete,
  signEnvelopeWrite,
  toTypedDataV4,
  ENVELOPE_TYPES,
} from '../src/signing';
import type { EnvelopeDomain, OakDeleteValue, OakWriteValue } from '../src/types';

interface VectorCase {
  name: string;
  mode: string;
  domain: EnvelopeDomain;
  primaryType: 'OakWrite' | 'OakDelete';
  message?: string;
  value: Record<string, unknown>;
  domainSeparator: string;
  structHash: string;
  digest: string;
  proposalId: string;
  signature: string;
  recovered: string;
}

const vectors = JSON.parse(readFileSync(new URL('./fixtures/oak-envelope-vectors.json', import.meta.url), 'utf8')) as {
  signer: { privateKey: string; address: string };
  cases: VectorCase[];
};
// The genesis image whose SHA-256 and size the binary vector signs.
const JPEG = new Uint8Array(readFileSync(new URL('./fixtures/do-it-live.jpeg', import.meta.url)));
const wallet = new Wallet(vectors.signer.privateKey);
const byName = (name: string): VectorCase => vectors.cases.find((c) => c.name === name)!;

describe('keccak256', () => {
  it('hashes the empty string', () => {
    expect(hexlify(keccak256(new Uint8Array()))).toBe('0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470');
  });

  it('matches ethers across block boundaries', () => {
    for (const size of [1, 31, 32, 135, 136, 137, 271, 272, 273, 4096]) {
      const bytes = randomBytes(size);
      expect(hexlify(keccak256(bytes))).toBe(ethersKeccak(bytes));
    }
  });
});

describe('EIP-712 envelope golden vectors (ethers 6.15)', () => {
  for (const vector of vectors.cases) {
    it(`${vector.name}: domain separator, struct hash, digest`, () => {
      const value = vector.value as unknown as OakWriteValue | OakDeleteValue;
      expect(domainSeparator(vector.domain)).toBe(vector.domainSeparator);
      expect(hashStruct(vector.primaryType, value)).toBe(vector.structHash);
      expect(envelopeDigest(vector.domain, vector.primaryType, value)).toBe(vector.digest);
      expect(vector.proposalId).toBe(vector.digest);
      // Independent check against ethers' encoder.
      expect(TypedDataEncoder.hash(vector.domain, { [vector.primaryType]: [...ENVELOPE_TYPES[vector.primaryType]] }, value))
        .toBe(vector.digest);
    });
  }

  it('mock domains carry no chainId, chain domains do', () => {
    expect(toTypedDataV4(byName('mock-write-text').domain, 'OakWrite', byName('mock-write-text').value as never).types.EIP712Domain!
      .map((f) => f.name)).toEqual(['name', 'version', 'salt']);
    expect(toTypedDataV4(byName('sepolia-write-binary-utf8').domain, 'OakWrite', byName('sepolia-write-binary-utf8').value as never)
      .types.EIP712Domain!.map((f) => f.name)).toEqual(['name', 'version', 'chainId', 'salt']);
  });

  it('mock-write-text: signEnvelopeWrite reproduces the proposalId, signature and form fields', async () => {
    const vector = byName('mock-write-text');
    const v = vector.value;
    const proposal = await signEnvelopeWrite(wallet, vector.domain, {
      message: vector.message!,
      organization: v.organization as string,
      contentType: v.contentType as string,
      createdAt: v.createdAt as number,
      deadline: v.deadline as number,
      salt: v.salt as `0x${string}`,
    });
    expect(proposal).toEqual({
      envelopeVersion: '1',
      walletAddress: vectors.signer.address,
      signature: vector.signature,
      proposalId: vector.proposalId,
      ethereumTxHash: vector.proposalId,
      createdAt: String(v.createdAt),
      deadline: String(v.deadline),
      salt: v.salt,
      message: 'hello oak',
      contentType: 'page',
      organization: 'acme',
      namespace: '',
      mimeType: '',
    });
  });

  it('sepolia-write-binary-utf8: hashes the UTF-8 message and the binary bytes as signed', async () => {
    const vector = byName('sepolia-write-binary-utf8');
    const v = vector.value;
    const proposal = await signEnvelopeWrite(wallet, vector.domain, {
      message: vector.message!,
      contentType: v.contentType as string,
      binary: JPEG,
      mimeType: 'image/jpeg',
      filename: 'do-it-live.jpeg',
      createdAt: v.createdAt as number,
      deadline: v.deadline as number,
      salt: v.salt as `0x${string}`,
    });
    expect(proposal.proposalId).toBe(vector.proposalId);
    expect(proposal.signature).toBe(vector.signature);
    expect(proposal.organization).toBe('');
    expect(proposal.mimeType).toBe('image/jpeg');
    expect(proposal.binary?.data.length).toBe(22216);
    expect(verifyTypedData(vector.domain, { OakWrite: [...ENVELOPE_TYPES.OakWrite] }, v, proposal.signature))
      .toBe(wallet.address);
  });

  it('binary as a Blob gives the same digest', async () => {
    const vector = byName('sepolia-write-binary-utf8');
    const v = vector.value;
    const proposal = await signEnvelopeWrite(wallet, vector.domain, {
      message: vector.message!, contentType: 'file', binary: new Blob([JPEG]), mimeType: 'image/jpeg',
      createdAt: v.createdAt as number, deadline: v.deadline as number, salt: v.salt as `0x${string}`,
    });
    expect(proposal.proposalId).toBe(vector.proposalId);
  });

  for (const name of ['mock-delete', 'local-delete-other-namespace']) {
    it(`${name}: signEnvelopeDelete reproduces the proposalId and signature`, async () => {
      const vector = byName(name);
      const v = vector.value;
      const proposal = await signEnvelopeDelete(wallet, vector.domain, {
        contentPath: v.contentPath as string,
        namespace: v.namespace as string,
        deadline: v.deadline as number,
        salt: v.salt as `0x${string}`,
      });
      expect(proposal).toEqual({
        envelopeVersion: '1',
        walletAddress: vectors.signer.address,
        signature: vector.signature,
        proposalId: vector.proposalId,
        ethereumTxHash: vector.proposalId,
        deadline: String(v.deadline),
        salt: v.salt,
        contentPath: v.contentPath,
        namespace: v.namespace,
      });
    });
  }
});

describe('envelope inputs', () => {
  const domain = byName('mock-write-text').domain;

  it('refuses an empty message', async () => {
    await expect(signEnvelopeWrite(wallet, domain, { message: '' })).rejects.toThrow(/message is required/);
  });

  it('refuses a signer without signTypedData', async () => {
    const signer = { getAddress: async () => wallet.address, signMessage: async () => '0x' };
    await expect(signEnvelopeWrite(signer, domain, { message: 'x' })).rejects.toThrow(/signTypedData/);
  });

  it('refuses a mimeType without a binary, and bad organizations or namespaces', async () => {
    await expect(signEnvelopeWrite(wallet, domain, { message: 'x', mimeType: 'text/plain' })).rejects.toThrow(/mimeType/);
    await expect(signEnvelopeWrite(wallet, domain, { message: 'x', organization: 'a b' })).rejects.toThrow(/organization/);
    await expect(signEnvelopeDelete(wallet, domain, { contentPath: '/x', namespace: 'acme' })).rejects.toThrow(/namespace/);
  });

  it('defaults createdAt, deadline and a random salt', async () => {
    const before = Date.now();
    const a = await signEnvelopeWrite(wallet, domain, { message: 'x' });
    const b = await signEnvelopeWrite(wallet, domain, { message: 'x' });
    expect(Number(a.createdAt)).toBeGreaterThanOrEqual(before);
    expect(Number(a.deadline)).toBeGreaterThan(Math.floor(before / 1000) + 3500);
    expect(a.salt).not.toBe(b.salt);
    expect(a.proposalId).not.toBe(b.proposalId);
  });
});

describe('parseEnvelopeDomain', () => {
  it('reads the published domain, normalizing the salt and keeping chainId only when present', () => {
    expect(parseEnvelopeDomain({ envelopeDomain: { name: 'Oak Chain', version: '1', salt: 'AB'.repeat(32) } }))
      .toEqual({ name: 'Oak Chain', version: '1', salt: `0x${'ab'.repeat(32)}` });
    expect(parseEnvelopeDomain({ envelopeDomain: { name: 'Oak Chain', version: '1', chainId: '31337', salt: `0x${'01'.repeat(32)}` } }))
      .toEqual({ name: 'Oak Chain', version: '1', chainId: 31337, salt: `0x${'01'.repeat(32)}` });
  });

  it('returns null without a domain (before genesis)', () => {
    expect(parseEnvelopeDomain({ mode: 'mock' })).toBeNull();
  });

  it('refuses a salt that is not bytes32', () => {
    expect(() => parseEnvelopeDomain({ envelopeDomain: { name: 'Oak Chain', version: '1', salt: '0x12' } })).toThrow(/salt/);
  });
});
