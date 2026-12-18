# @oak-chain/sdk

Official SDK for Oak Chain - decentralized content repository built on Jackrabbit Oak with Ethereum payments and validator-hosted binary storage.

## Installation

```bash
npm install @oak-chain/sdk
# or
yarn add @oak-chain/sdk
# or
pnpm add @oak-chain/sdk
```

### Peer Dependencies

For signing you need a signer such as an ethers.js v6 `Signer` (it provides
`signTypedData` for envelopes and `signMessage` for the legacy form):

```bash
npm install ethers
```

## Quick Start

```typescript
import { OakChain } from '@oak-chain/sdk';
import { ethers } from 'ethers';

// Create SDK instance
const oak = new OakChain({
  network: 'sepolia', // or 'mainnet', 'localhost'
  authToken: process.env.OAK_VALIDATOR_AUTH_TOKEN, // the validator token
  signer: wallet, // ethers.js Signer
});

// Register the wallet on every member you may write through, then write
await oak.client.registerOnAllMembers();
const write = await oak.client.writeContent({ message: 'hello, Oak Chain' });

// Read content
const response = await oak.client.readContent('/oak-chain/0x742d.../content/page');
if (response.success) {
  console.log(response.data);
}

// Subscribe to real-time updates
oak.sse.onContentChange((event) => {
  console.log('Content changed:', event.data.path);
});
oak.connect();
```

## Breaking changes (unreleased)

- **Removed request fields:** `ipfsCid`, `intentToken` and `paymentTier` are gone
  from `WriteProposal`, `DeleteProposal`, `signWriteProposal` and
  `signDeleteProposal`. Validators refuse `ipfsCid`/`intentToken` and ignore
  `paymentTier`. Binaries go to the validator as the multipart `file` part
  (`binary` on a write).
- **`message` is required:** writes with an empty `message` are refused by the
  SDK (`MESSAGE_REQUIRED`, or a thrown error from the signing helpers) before the
  validator would answer `400 message_required`. It is sent and verified exactly
  as given.
- **Leader redirects are followed by the SDK** (`redirect: 'manual'`), so the
  token and the body reach the leader when it is a configured member; fetch
  would drop `Authorization` on a cross-origin redirect.
- **`OakChainOptions.signer`** is typed as `Signer` (was `unknown`).
- **`healthCheck()`** reads the validator's `"status":"UP"` (it compared with
  `"ok"` and so always returned false).

## Features

### Validator token

Every validator route except `/health` and `/health/local` requires the
validator token. Pass it as `authToken`; the client sends it as
`Authorization: Bearer <token>` on every request. A member that is not the
leader answers writes with `307` to the leader; the client follows that redirect
itself and keeps the token only when the leader is the `endpoint` or one of the
`members` (anywhere else it drops the header, as fetch does), so list every
member.

```typescript
import { createClient } from '@oak-chain/sdk';

const client = createClient({
  endpoint: 'https://validators.oak-chain.io',
  network: 'mainnet',
  authToken: process.env.OAK_VALIDATOR_AUTH_TOKEN,
  members: ['https://validator-1.oak-chain.io', 'https://validator-2.oak-chain.io'],
  signer: wallet,
});
```

The SSE client (`OakChainSSE`) uses `EventSource`, which cannot send headers,
so it does not carry the token; see [Real-Time Streaming](#real-time-streaming-sse).

### Registration

Writes and deletes are admitted only for a wallet registered
(`POST /v1/register-client`) on the member that admits them. Registration is
member-local and a write may be admitted by whichever member leads, so register
on every member:

```typescript
// One member (default: the client's endpoint); walletAddress defaults to the signer
await client.registerClient({ clientType: 'supply-chain' });

// The endpoint plus every configured `members` entry (or pass your own list)
const { ok, results } = await client.registerOnAllMembers();
if (!ok) console.warn(results.filter((r) => !r.response.success));
```

### Content Operations

```typescript

// Read content (maps to /api/explore?path=...)
const content = await client.readContent('/oak-chain/0x.../content/page');

// Read tree depth is not supported by the validator API (reserved for future)
const tree = await client.readContentTree('/oak-chain/0x.../content', 2); // returns NOT_SUPPORTED

// List children is not supported by the validator API (reserved for future)
const children = await client.listChildren('/oak-chain/0x.../content'); // returns NOT_SUPPORTED

// Check existence
const exists = await client.exists('/oak-chain/0x.../content/page');
```

### Write Operations

`writeContent` and `deleteContent` sign and submit the way the validator admits
them:

- **Signed admission envelope (default).** When `GET /v1/blockchain/config`
  publishes `envelopeDomain`, the write is signed as EIP-712 `OakWrite` typed
  data (`signTypedData`), and a delete as `OakDelete`. The `proposalId` is the
  EIP-712 digest, so it cannot be replayed under another id, binary or path.
  Chain modes accept only envelopes.
- **Legacy form.** Without `envelopeDomain` (a mock validator before genesis, or
  an older validator) the SDK falls back to the EIP-191 `personal_sign` over
  `message` (delete: `contentPath`) with a random `proposalId`. Mock validators
  admit it unless `admission.envelope=required`. Force either form with
  `{ admission: 'envelope' | 'legacy' }`.
- **Settlement.** Under `settlement: "simulated"` (mock) no payment is made and
  `ethereumTxHash` is the `proposalId`; a `pay` callback is never called. Under
  `settlement: "chain"` the SDK calls `pay({ kind, proposalId, walletAddress })`
  after signing (the payment is keyed to the proposalId) or uses
  `options.ethereumTxHash`; without either it returns `PAYMENT_REQUIRED` and
  submits nothing.

```typescript
const result = await client.writeContent(
  {
    message: JSON.stringify({ 'jcr:title': 'My Page' }), // required, sent verbatim
    organization: 'MyOrg',
    contentType: 'page',
    // binary: bytes, mimeType: 'image/jpeg', filename: 'photo.jpg',
  },
  { pay: async ({ proposalId }) => payForProposal(proposalId) }, // chain settlement only
);

// Track the lifecycle by proposalId (the envelope digest)
const status = await client.getProposalStatus(result.proposalId!);

await client.deleteContent({ contentPath: '/oak-chain/.../content/page-...' });
```

The config is read once per client; `getAdmissionContext(true)` re-reads it
(for example after genesis).

#### Lower-level signing

```typescript
import { parseEnvelopeDomain, signEnvelopeWrite, signEnvelopeDelete, toTypedDataV4 } from '@oak-chain/sdk';

const config = await client.getBlockchainConfig();
const domain = parseEnvelopeDomain(config.data); // {name, version, chainId (absent in mock), salt}

const proposal = await signEnvelopeWrite(wallet, domain!, { message: 'hello', organization: 'acme' });
// proposal.ethereumTxHash defaults to proposal.proposalId (simulated settlement);
// for chain settlement pay for proposal.proposalId and set ethereumTxHash.
await client.proposeWrite(proposal); // form fields, or multipart with `binary`
```

`signEnvelopeWrite`/`signEnvelopeDelete` take any signer with ethers v6's
`signTypedData(domain, types, value)`. For wallets that take JSON typed data
(MetaMask `eth_signTypedData_v4`, viem), `envelopeWriteValue` and
`toTypedDataV4(domain, 'OakWrite', value)` build the payload, and
`envelopeDigest` gives the proposalId. `signWriteProposal`/`signDeleteProposal`
still build the legacy form.

### Real-Time Streaming (SSE)

```typescript
import { createSSEClient } from '@oak-chain/sdk';

const sse = createSSEClient({
  endpoint: 'https://validators.oak-chain.io',
  eventTypes: ['content', 'delete', 'binary', 'wallet', 'consensus'],
});

// Subscribe to content changes
sse.onContentChange((event) => {
  console.log(`${event.data.action}: ${event.data.path}`);
});

// Handle connection state
sse.onStateChange((state) => {
  console.log('Connection state:', state);
});

// Connect
sse.connect();

// Later: disconnect
sse.disconnect();
```

`EventSource` cannot send an `Authorization` header, so against a validator
that requires a token the stream works only where the browser holds a validator
session (sign-in at `/login` on the same origin).

### IPFS Binary Storage

The IPFS helpers talk to an IPFS node, not to validators: validators no longer
accept `ipfsCid`. To store a binary in Oak Chain, pass `binary` to
`writeContent` (or `signEnvelopeWrite`).

```typescript
import { createIPFSClient, createBinaryReference } from '@oak-chain/sdk';

const ipfs = createIPFSClient({
  apiEndpoint: 'http://localhost:5001',
  gatewayUrl: 'https://ipfs.io',
});

// Upload a file
const file = new File(['Hello, IPFS!'], 'hello.txt', { type: 'text/plain' });
const { cid, size, mimeType } = await ipfs.upload(file);

// Create binary reference for Oak Chain
const binaryRef = createBinaryReference(cid, mimeType, size, 'hello.txt');

// Include in content write
const content = {
  'jcr:primaryType': 'dam:Asset',
  'jcr:content': {
    'renditions': {
      'original': binaryRef,
    },
  },
};

// Fetch binary
const data = await ipfs.fetch(cid);

// Verify binary matches CID
const isValid = await ipfs.verify(cid, data);
```

## API Reference

### OakChainClient

Main client for HTTP API operations.

| Method | Description |
|--------|-------------|
| `readContent(path)` | Read content node |
| `readContentTree(path, depth)` | Not supported (reserved for future) |
| `listChildren(path, page, pageSize)` | Not supported (reserved for future) |
| `exists(path)` | Check if path exists |
| `writeContent(params, options)` | Sign (envelope or legacy) and submit a write, settlement-aware |
| `deleteContent(params, options)` | Sign (envelope or legacy) and submit a delete, settlement-aware |
| `proposeWrite(proposal)` | Submit a signed write (envelope or legacy; multipart with `binary`) |
| `proposeDelete(proposal)` | Submit a signed delete (envelope or legacy) |
| `registerClient(params, endpoint?)` | Register a wallet on one member |
| `registerOnAllMembers(params, endpoints?)` | Register a wallet on the endpoint and every member |
| `getAdmissionContext(refresh?)` | Settlement mode and envelope domain (cached) |
| `getProposalStatus(proposalId)` | Fetch proposal lifecycle status |
| `getBlockchainConfig()` | Fetch validator blockchain/runtime config |
| `getReleaseFlow()` | Fetch public release-flow description |
| `getClusterStatus()` | Get cluster status |
| `getValidators()` | Get validator list |
| `healthCheck()` | Health check |

### OakChainSSE

SSE client for real-time streaming.

| Method | Description |
|--------|-------------|
| `connect()` | Connect to SSE stream |
| `disconnect()` | Disconnect from stream |
| `on(eventType, handler)` | Subscribe to event type |
| `onContentChange(handler)` | Subscribe to content changes |
| `onEpochFinalized(handler)` | Subscribe to epoch events |
| `onError(handler)` | Subscribe to errors |
| `onStateChange(handler)` | Subscribe to state changes |

### OakChainIPFS

IPFS client for binary storage.

| Method | Description |
|--------|-------------|
| `upload(file, options)` | Upload file to IPFS |
| `uploadFromUrl(url, options)` | Upload from URL |
| `fetch(cid)` | Fetch binary by CID |
| `fetchBlob(cid, mimeType)` | Fetch as Blob |
| `isAvailable(cid)` | Check CID availability |
| `calculateCID(data)` | Calculate CID without upload |
| `verify(cid, data)` | Verify data matches CID |
| `getGatewayUrl(cid)` | Get gateway URL |

## Types

All TypeScript types are exported:

```typescript
import type {
  WalletAddress,
  ProposalId,
  ContentPath,
  ContentNode,
  WriteProposal,
  EnvelopeWriteProposal,
  EnvelopeDomain,
  SSEEvent,
  // ... and more
} from '@oak-chain/sdk';
```

## Payment and settlement

Requests no longer carry `paymentTier`. `getBlockchainConfig()` reports
`settlement` (`simulated` or `chain`), `requiresMetaMask` and `envelopeDomain`;
`writeContent`/`deleteContent` follow them (see [Write Operations](#write-operations)).
The SDK never makes a payment itself; under chain settlement it calls your
`pay` callback with the proposalId. Use these validator surfaces for runtime
behavior:

- `getBlockchainConfig()`
- `getReleaseFlow()`
- `getProposalStatus(proposalId)`

## Networks

| Network | Endpoint | Contract |
|---------|----------|----------|
| Mainnet | `https://validators.oak-chain.io` | TBD |
| Sepolia | `https://sepolia.validators.oak-chain.io` | TBD |
| Localhost | `http://localhost:8090` | N/A |

## License

Apache-2.0

## Links

- [Documentation](https://oak-chain.io/docs)
- [GitHub](https://github.com/oak-chain/sdk)
- [Oak Chain](https://oak-chain.io)
