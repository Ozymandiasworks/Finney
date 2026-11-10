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

## One future focused native regression

No regression execution is claimed by these source files. The single test creates
two independently provisioned clients with separate fresh artifact roots, pins their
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
usage; this increment has not executed those calls. The query supplied declaration/
source evidence without importing or executing the native library.

The unchanged host `relay_pb.js` raw SHA-256 is
`c1a5d30cd8a760f03415f27f31336b09fa1faa1f5dbd3997fb2edde26b8ed800`.
The observed guest raw SHA-256 is
`1b6ec5f60dd3fd7673bf2aaa207343a11c8ca6ed50a8627df02cd1e14ebe39ec`.
A host byte comparison established that converting the host's line endings to CRLF
produces the latter exact hash. The test allowlists these two raw hashes only; it
does not normalize arbitrary files or infer runtime success from source equivalence.
No reused source file was modified to reconcile that difference.

## Integration limits

The existing relay `Message` encryption enum has no accepted mapping for native
Signal type/session metadata. These bytes must not be placed under EphemeralDH
scheme 1 or an invented scheme 2. Relay integration still needs an explicit compatible
mapping and a real contact-to-messaging-key trust policy. The targeted review of this
changed trust/state boundary and the authorized focused native result remain required
before packaged/UI integration or reliance. This increment closes no alpha/product gate.
