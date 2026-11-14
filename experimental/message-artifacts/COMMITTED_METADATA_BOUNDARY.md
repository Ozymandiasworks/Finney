# Committed metadata request boundary (candidate v1)

Source baseline: f150e33ac5bb4e7e927d463e8b93eca23d5ab577. This is an unintegrated backend candidate for focused review before commit. Existing store, app, worker/protocol, build and GUI source are unchanged. Gate 1 remains blocked and A1 incomplete.

## Ownership and construction

Trusted code calls createCommittedMetadataBoundary(store.inspectCommitted, knownIds). The synchronous capability is captured once. knownIds is a copied set of 0..20 unique lowercase 64-hex public artifact IDs, supplied from trusted retained references. It cannot be extended by requests. Proxies, nonplain arrays, sparse/accessor/extra/symbol entries and invalid IDs refuse construction with the fixed Error message METADATA_INVALID_CAPABILITY, without invoking the capability. The caller receives only frozen request(text) and close() methods. The constructor and bound capability must remain in trusted code; constructing a fresh handler creates a fresh budget and must not be delegated to untrusted callers.

There is no directory scanning, retained-ID index/persistence, root/network/profile selection, payload retrieval, key/session export or new cryptography. The existing worker owns the store. This module does not authenticate an IPC sender, frame, origin, person or wallet generation, and is not wired to any renderer or protocol. Such integration requires a separate authorized ownership/admission design and review. Trusted runtime intrinsics and a synchronous inspectCommitted implementation are prerequisites; this is not isolation from compromised code in the same JavaScript realm.

## Request grammar

request accepts only a primitive string, at most 2048 UTF-16 code units and 2048 UTF-8 bytes, checked before JSON.parse. Exactly this canonical JSON encoding is accepted, with no whitespace, alternate key order, duplicate keys, escapes or alternate numeric spelling:

    {"version":1,"requestId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","ids":["1111111111111111111111111111111111111111111111111111111111111111"]}

version is exactly 1. requestId is exactly 32 lowercase hex characters. ids is a dense array of 0..20 unique lowercase 64-hex strings, all enrolled at construction. Empty arrays are valid. Canonical encoding must equal JSON.stringify of the validated fixed record. The entire request is validated and copied before any store call. Unknown IDs, extra fields (including paths/network/profile), malformed or noncanonical input yield INVALID_REQUEST with null correlation. requestId is only correlation, not authentication, replay prevention or idempotency. Every successful repeated request revalidates the bytes and consumes budget; there is no cache.

## Response grammar and validation

All returns are primitive JSON strings. Success has exactly version, requestId, ok:true and artifacts in that order. artifacts preserves request order and contains only records with id, ciphertextBytes and state:COMMITTED_CIPHERTEXT. Response length is at most 4096 bytes (all accepted response characters are ASCII). Metadata IDs must match the requested IDs positionally. Lengths are safe integers in 1..1048576, matching the current store bound. Arrays and rows are validated through own data descriptors; proxies, accessors, holes, extra/symbol fields, wrong count/order/state/length, promises and other shapes refuse. Metadata is copied before serialization; the original output is never serialized or returned.

Failure has exactly version:1, requestId, ok:false and code. Codes are INVALID_REQUEST, LIMIT, CLOSED and UNAVAILABLE. Correlation is null unless the complete request had validated before a store failure or an in-flight close/fault. Exceptions are caught without examining their messages, codes or other properties. No error detail, path, payload, key, timestamp, partial artifacts or capability is returned.

COMMITTED_CIPHERTEXT means only that the bound existing opaque-byte verifier accepted each requested record at read time. It does not establish encryption, decryptability, preparation-time verification, authenticated identity, delivery, durable outbox or private recovery. Reads are sequential, not an atomic batch snapshot.

## Lifecycle and limits

OPEN starts with 20 attempts. Every OPEN request, including invalid input, consumes one attempt before parsing. A validated request enters BUSY and invokes inspectCommitted once with a frozen ID array. Valid output returns success and resumes OPEN with the remaining budget. Further calls when remaining is zero return LIMIT without parsing or reading. A reentrant BUSY call consumes one remaining slot if available, permanently faults the handler and returns UNAVAILABLE; the outer result is suppressed even at the budget edge.

Any capability exception or malformed output moves the handler to FAULTED; the current response is UNAVAILABLE with validated correlation, later calls are UNAVAILABLE with null correlation, and no further store call occurs. There is no retry, skipping, repair or deletion. close() always sets CLOSED, returns undefined and is idempotent. CLOSED is permanent, takes precedence over budget/fault and returns CLOSED without parsing/reading. A close during the synchronous capability call suppresses late success and retains validated correlation for that in-flight response. Closing does not cancel native work, erase retained references or destroy store data.

The bounds limit accepted data, reads and lifetime attempts. They are not hard CPU/property-enumeration/I/O deadlines. Existing filesystem race handling remains the store's responsibility. OS-managed read/access metadata is uncontrolled. No hard process-tree termination, OS restart, power-loss, erasure or crash-durability property is established.

## Focused validation

The adjacent committed-metadata-boundary.test.cjs requires a fresh absolute fixture directory. It retains synthetic public fixtures, uses the real existing store for positive, corruption and repeated-read groups, and uses doubles only for boundary/lifecycle/output failures. The planned single host invocation covers 13 named groups; its actual result must be read from the task packet, not inferred from this contract. No prior broad suite, native Signal, app, GUI or VM run is included. Missing/relative/existing fixture destination guards are source behavior; no extra CLI invocations are authorized to exercise them here.

Construction choices and the new request boundary require focused independent review. No commit, integration, package build or gate acceptance is implied by candidate completion or host test success.
