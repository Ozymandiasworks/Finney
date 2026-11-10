# Experimental volatile two-client sessions

This source-only increment provides independent in-process Signal session endpoints
connected to the existing exact-ciphertext artifact store. It does not activate a
product feature, UI, IPC method, relay, registry, wallet, network operation or
persistent messaging identity. It is not a two-process messaging product.

## Internal contract

`createEphemeralClient({ signal, address, artifactStore })` receives trusted main-process
dependencies: the pinned native module, a fresh device-1 `ProtocolAddress`, and that
endpoint's own artifact store. Address names are bounded ASCII fixture identifiers.
Each invocation creates a private memory backend and provisions its own fresh
identity and prekeys through the unchanged profile code. The returned object exposes
only a copied `publicBundle` and these methods:

- `bindPeer({ address, bundle, expectedIdentityKey })` binds one distinct peer.
  The expected identity bytes must come independently from the trusted fixture
  bootstrap. An invalid binding leaves the endpoint unbound; a successful binding
  cannot be replaced. The bundle identity must equal that pin before native bundle
  validation. Embedded signatures establish consistency with that key, not a
  person's identity. There is no TOFU, contact discovery, wallet-address binding,
  manual key-transfer scheme or production identity proof.
- `prepareText(text)` accepts nonempty well-formed text of at most 1024 UTF-16 units
  and 1024 UTF-8 bytes. It produces the existing `Payload` with timestamp zero and
  one headerless `text-utf8` entry, matching `TextItem` semantics. It initializes an
  outbound prekey session only if no session exists, then uses native
  `signalEncrypt`. Exact serialized ciphertext is stored, reopened and compared
  before staged ratchet changes and a prepared marker commit together. Only then
  does it return `{ id, type, length }`; it returns no ciphertext.
- `readPrepared(id)` accepts only an ID in this client's committed prepared
  records. It reopens the artifact and returns a copied internal `{ type, bytes }`
  value to the trusted caller. This is an in-process native message seam, not a new
  serialized envelope, renderer capability, external transport or arbitrary file reader.
- `receive({ type, bytes })` accepts only bounded copied ciphertext and native
  PreKey or Whisper type for the fixed peer/local addresses. It stores and reopens
  exact incoming ciphertext, uses the corresponding native decrypt API with a fresh
  staged adapter, validates the bounded payload, and atomically commits ratchet
  changes plus an accepted marker before returning text. Failed authentication,
  replay or payload parsing releases no text and discards staged mutations.
- `close()` drops private state references. It is idempotent after close and refuses
  while an operation is pending. Await that operation before closing.

Per-adapter prototype overrides reject unknown peer addresses, unknown/replaced
identity keys and session access for another address. They leave the legacy staged
store unchanged. Memory reads/writes copy values; batches clone then swap without
an intervening await. Neither private records nor backend access are returned.

Each endpoint admits one pending operation with no queue, at most 20 combined
prepare/receive attempts and 20 prepared reads. Admitted validation failures count;
busy refusals do not. Ciphertext is limited to 1 MiB and decrypted bytes to 4096
before payload parsing. Fatal UTF-8 decoding preserves a legitimate BOM as text.
Canonical reconstruction rejects extra fields/entries/headers, nonzero timestamps,
unsupported kinds and alternate protobuf encodings. No automatic retry occurs.

Every failure after native encryption begins is terminal for that endpoint,
including artifact write/readback or memory commit ambiguity. It returns the fixed
`SESSION_SENDER_FAULTED` error, exposes no prepared result, drops private references,
and refuses future work with `SESSION_FAULTED`. It never rolls back and then encrypts
fresh text with a possibly reused message key. Receiver commit ambiguity is likewise
terminal (`SESSION_RECEIVER_FAULTED`). Other failures use bounded
`EphemeralClientError` codes without native error details or message/key logging.

All session, prekey, prepared and accepted records are volatile. Closing does not
promise deterministic memory zeroization in JavaScript/native garbage collectors.
Ciphertext artifacts remain on disk, but this client supplies no private-state
export, restart restoration or durable recovery mechanism.

## Focused native regression provenance

The core native fixture ran on 2026-11-10 at 18:17Z against native-core commit
`a4095fd0bf26117b6250e692c600216d9797169a`: 1 test, 1 pass, 0 fail, 0 skip and
0 cancelled. Its evidence is preserved outside this repository, under the workspace
parent at `FINNEY_CONTROL/REPORTS/BUILDER/2026-11-10_TWO_CLIENT_SESSION_V3_NATIVE_FIXTURE_02_V1.md`.
Earlier source-only and future-run labels describe the historical pre-run state.
This result covers the core fixture, not the preparation adapter below.

The single test creates two independently provisioned clients with separate fresh
artifact roots, pins their
generated public identities, delivers A's native PreKey message to B and B's native
Whisper reply to A, checks exact reopened artifacts and committed marker behavior,
rejects tampering/replay, and injects a post-write sender failure. The final assertion
requires that another prepare cannot invoke native encryption again. It exposes no
private-state snapshots or client test hooks. Source ordering and these observable
checks support the commit boundary; this is not crash/persistence qualification or
an exhaustive malformed-payload, native-library or protocol audit.

Run only after separate authorization in the existing admitted disposable standard-
account offline Windows x64 lab, from `C:\FinneyA1Lab\source`, using the explicitly
selected installed Node v24.19.0 executable:

```powershell
& 'C:\Program Files\nodejs\node.exe' experimental/two-client-session/test/client-artifact.test.mjs
```

Do not supply extra Node flags, arguments or `FINNEY_`, `ELECTRON_`, `NODE_`
environment overrides. Before native/client loading, the test reuses unchanged
`requireGuest('offline')` admission and verifies fixed source/package resolution,
Node executable path/version/hash, observed libsignal 0.102.1 package/JS/declaration/Windows-native hashes,
and the observed google-protobuf 3.19.1 manifest hash. It creates separate fresh
`finney-session-a-*` and `finney-session-b-*` roots under the existing fixtures
directory and preserves their ciphertext artifacts after closing both clients.
It does not acquire retained A1 profiles or run broad compatibility/GUI tests.

The 2026-11-10 read-only installed-source query confirmed PreKey=3, Whisper=2 and
the four native session signatures, including the mandatory local address argument.
`ProtocolAddress.name()`, `toString()` and construction follow existing repository
usage. At the time of that pre-run query, this increment had not executed those calls.
The query itself supplied declaration/source evidence without importing or executing
the native library; the subsequent native fixture result is recorded above.

The unchanged host `relay_pb.js` raw SHA-256 is
`c1a5d30cd8a760f03415f27f31336b09fa1faa1f5dbd3997fb2edde26b8ed800`.
The observed guest raw SHA-256 is
`1b6ec5f60dd3fd7673bf2aaa207343a11c8ca6ed50a8627df02cd1e14ebe39ec`.
A host byte comparison established that converting the host's line endings to CRLF
produces the latter exact hash. The test allowlists these two raw hashes only; it
does not normalize arbitrary files or infer runtime success from source equivalence.
No reused source file was modified to reconcile that difference.

## Trusted peer preparation adapter

`createPeerPreparationAdapter({ sender, recipient })` accepts two distinct,
already-bound endpoints from trusted main-process fixture bootstrap. It creates no
clients, binds no peers and accesses no keys. Plain Node is allowed for pure tests;
an exposed Electron `process.type` must be `browser`. The frozen public surface is
only `prepare(text)` and `close()`.

Before invoking either endpoint, `prepare(text)` rejects empty, nonprimitive or
malformed Unicode text, text over 1024 UTF-16 units, or text over 1024 UTF-8 bytes
with `INVALID_REQUEST`. It then awaits sender preparation, reopens that sender's
committed artifact, checks the bounded record and packet, copies the ciphertext,
and awaits recipient receipt. Native types 3 and 2 alone are admitted. The artifact
ID is the sender's context-bound ID, not a recomputed plaintext or ciphertext hash.
Only an exact plaintext match releases
`{ ok: true, artifactId, ciphertextBytes, verified: true }`; no plaintext, packet,
endpoint, key, state or counter is exposed by the adapter.

There is one pending preparation and no queue. At most 20 local attempts are
admitted while open, including invalid input and busy refusals; exhausted adapters
return `LIMIT` before endpoint calls. Concurrent attempts return `BUSY`.
Refusals resolve only `{ ok: false, code }` with one of those fixed codes or `CLOSED`.
Any pipeline failure or mismatch after invoking sender preparation permanently
closes the pair and returns `CLOSED`, with no raw endpoint error, retry, rollback or
fresh encryption. `close()` closes admission immediately. If a stage is pending,
both underlying closes wait until it settles; no later stage or success metadata
can escape after closure. Cleanup attempts both synchronous closes, swallows their
private failures, drops endpoint references and never reopens the adapter.

The new `test/preparation-adapter.test.js` is one focused pure Node test using only
endpoint doubles. It passed once on 2026-11-10 at 18:39Z using Node v24.19.0:
1 test, 1 pass, 0 failures, 0 skipped and 0 cancelled. It covers metadata and byte-copy
boundaries, input and attempt limits, terminal pipeline failures, and deferred
cleanup during every awaited stage. Doubles provide no native cryptography proof.
GUI integration remains pending. Fixture identity pins do not authenticate an
actual person; an in-process verified preparation is not external delivery, and
this adapter adds no persistence, durable recovery or new trust mechanism.

## Integration limits

The existing relay `Message` encryption enum has no accepted mapping for native
Signal type/session metadata. These bytes must not be placed under EphemeralDH
scheme 1 or an invented scheme 2. Relay integration still needs an explicit compatible
mapping and a real contact-to-messaging-key trust policy. The core native fixture
result above does not replace targeted review of the adapter's changed trust/state
boundary or authorize packaged/UI integration or reliance. This increment closes
no alpha/product gate.
