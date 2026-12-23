# Pinned artifact history backend (candidate v1)

Baseline: 37261b16b7c340b4847d2e85866b6925d4824fcb. This standalone candidate composes the unchanged public-reference-store, artifact-store and committed-metadata-boundary modules. It requires focused independent review before commit. No app, worker/coordinator, protocol, build, renderer/preload, GUI or package integration is included. Gate 1 remains blocked and A1 incomplete.

## Exact API and construction

openPinnedArtifactHistory(options) accepts a plain nonproxy own-data record with exactly referenceRoot, artifactRoot, network, profile and snapshotId. Accessors, missing/extra/symbol fields, arrays and other prototypes refuse. All fields are validated and copied before any store construction/filesystem access.

The roots are primitive nonempty absolute strings, each at most 4096 UTF-16 code units and 4096 UTF-8 bytes, with no NUL. Windows paths must be fully qualified drive or UNC forms; drive-relative/root-relative and device-namespace forms refuse. Roots are normalized with path.resolve. Equal or ancestor/descendant paths in either direction refuse using path.relative with platform path semantics. Both roots must already exist; the factory never creates directories or chooses defaults. Existing constructors perform their unchanged canonical-path/ancestor/type/link/root-identity checks.

The owner supplies dedicated physically distinct, nonoverlapping public-reference and artifact locations. Lexical overlap rejection plus inherited canonical checks is not a complete filesystem-alias, mapped-drive, mount or race proof. Physical root admission remains a trusted-owner prerequisite; no new filesystem probing or native alias enforcement is added. Only fresh ordinary Windows fixture roots are exercised here.

network is exactly xec-testnet or xec-regtest; profile is exactly client-a or client-b; snapshotId is a primitive string of exactly 64 lowercase hex characters. These fixed values are shared by both stores. The owner externally retains the expected snapshot ID; the factory does not discover a snapshot or choose latest/current state.

Construction creates the existing public-reference store, creates the existing artifact store, reopens only snapshotId through the reference store, copies/freezes its public IDs and binds the artifact store's inspectCommitted to the existing metadata boundary. It does not call request or inspectCommitted while opening and consumes no caller request budget. Snapshot validation proves only acceptance of reference bytes under the existing format/context/hash checks. Artifact root construction does not verify every referenced artifact.

Success returns a frozen object with exactly:

- ids: a frozen copied ordered array of 0..20 public artifact IDs;
- request(text): the unchanged metadata boundary request function;
- close(): the unchanged metadata boundary close function.

No raw store, root, Node, payload, key, session, put/get or snapshot-writing capability escapes. Returned public IDs remain available after close; no erasure is claimed. Mutating the original options after opening cannot change captured roots/context/enrollment. Later reference-file changes do not refresh an already-open handler. Reopening the factory is a new trusted authorization/lifetime decision and resets the request budget; constructor access must not be delegated to an untrusted renderer.

Every failure during validation/construction/reopen/enrollment throws a new Error with fixed message and code HISTORY_OPEN_FAILED. The catch has no original exception binding and never reads/copies its message, code, stack or other properties. No partial handler, fallback, repair, retry or enrollment refresh is returned. Ordinary new Error stacks identify source call sites; they are not a public wire contract. The unchanged dependencies retain their own internal validation/error behavior. Electron main/renderer exclusions are inherited through both constructors; no process bypass is introduced.

## Requests and lifetime

request accepts only the existing canonical primitive JSON grammar, for example:

    {"version":1,"requestId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","ids":["1111111111111111111111111111111111111111111111111111111111111111"]}

The example ID must actually be enrolled. Input is bounded to 2048 UTF-16 units and UTF-8 bytes, version is 1, requestId is 32 lowercase hex characters, and ids contains 0..20 unique enrolled lowercase 64-hex IDs. Exact field order/encoding is required; whitespace, extras, alternate order/number spelling/escaping and duplicate keys refuse. Empty requests are valid. Caller correlation is neither authentication nor replay prevention.

Metadata success is a primitive JSON string containing only version, requestId, ok:true and ordered artifacts with id, ciphertextBytes and COMMITTED_CIPHERTEXT state. The existing boundary validates/copies output and limits it to 4096 ASCII bytes. Each admitted nonempty query revalidates the actual requested records using inspectCommitted; no cache or complete artifact validation is inferred from opening.

The full 20-attempt lifetime budget includes invalid requests. INVALID_REQUEST, LIMIT, CLOSED and UNAVAILABLE remain the fixed request failure codes; correlation is null except where the original boundary retains a fully validated in-flight correlation. Exhausted/closed/faulted handlers perform no further store reads. Store/output faults and reentry permanently fault the handler and suppress late success. close is permanent/idempotent and also suppresses in-flight success. It cannot cancel ongoing synchronous work or erase retained references. These are inherited boundary properties, not a new lifecycle or concurrency mechanism.

## Scope and evidence limits

Public snapshots expose plaintext public-ID grouping/context. A reference pin is not authenticated identity, freshness, a latest pointer or rollback protection. References can name absent artifacts. COMMITTED_CIPHERTEXT means the existing opaque-byte verifier accepted requested data at read time; it is not proof of encryption, decryptability, delivery, private-key/session recovery, authenticated persons or durable outbox.

Trusted constructor ownership, same-realm intrinsics/code and synchronous filesystem providers remain prerequisites. No sender/frame/origin authorization, IPC adapter or renderer capability is introduced. The factory adds no filesystem implementation, writes, root discovery, directory creation, mutable pointer, locking protocol, crypto or dependency. Sequential filesystem checks are not atomic path capabilities or atomic batches; file fsync in fixture setup does not establish directory/crash/power-loss durability. No OS restart, erasure or hard CPU/IO deadline is established.

The adjacent pinned-artifact-history.test.cjs requires an explicit fresh absolute fixture root and preserves all synthetic evidence. Its single planned host run uses the three actual reviewed modules for public artifact creation/reference save in setup, then tests real factory reopen/query without unexpected writes. Eight named groups cover ordered metadata/exposed surface, empty/max enrollment and untouched budget, pre-IO option/root/pin validation, actual opening failures, sanitized exception injection, missing/tampered artifacts and terminal fault, fixed context/enrollment with invalid-attempt accounting, and close/reentry suppression including the last budget slot.

Small temporary filesystem spies/fault callbacks observe branches otherwise unavailable to the harness; they do not change production dependencies on disk. The missing-after-open case retains the original synthetic payload in its own fixture after moving it out of the artifact record. Other corruption cases intentionally alter synthetic files and preserve the resulting evidence. File inventories exclude access times. Fixture directory guards, other platform paths, mapped-drive/alias coverage and the Electron process.type branch are inspected or inherited behavior, not separately executed qualification.

Actual results/runtime/module hashes are recorded in the task packet, not inferred from this contract. No historical suite replay, app/build, Electron/Signal children, GUI/VM, network, funds or private data is used. Stop after candidate delivery for OM verification and focused independent review; no commit or automatic next task is authorized by candidate completion.
