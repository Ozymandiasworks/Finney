# Immutable public reference snapshots (candidate v1)

Source baseline: e6c4e92f6f8e63f0e72f0424f3e951fe7c715927. This new standalone backend candidate requires focused independent review before commit. Existing artifact store, metadata boundary, app/worker/protocol/build and GUI bytes are unchanged. Gate 1 remains blocked and A1 incomplete.

## Authority and API

createPublicReferenceStore({ root, network, profile }, io = fs) returns only frozen put(ids) and get(snapshotId) methods. Construction requires an existing dedicated absolute root, fixed network xec-testnet or xec-regtest, and fixed profile client-a or client-b. Options must be a plain own-data record with exactly these three fields. A trusted owner supplies the root/context and optional synchronous IO implementation; requests cannot change them. The current process exclusion is preserved: an Electron process.type other than browser refuses. This is not IPC caller authentication or renderer integration.

put copies and validates the complete input before per-call filesystem access. Input is a dense plain array of 0..20 unique lowercase 64-hex public artifact IDs. Proxies, accessors, holes, symbols, extras, nonstrings, duplicate or malformed IDs refuse. get accepts only a lowercase 64-hex expected snapshot ID, validated before IO. Construction itself inspects the root and ancestors; invalid request inputs do not bypass those construction checks.

Successful put returns the snapshot ID. Successful get returns a new frozen ordered ID array. No filesystem path, payload, text, timestamp, key, session, store capability or private recovery material is returned or persisted by this API. Public-ID grouping and network/profile context are plaintext metadata: this store supplies no metadata confidentiality. Do not supply data that requires confidential storage.

The trusted owner must separately retain the expected snapshot ID. There is no root scanning, discovery, latest pointer, current-generation index, enrollment refresh, fallback, mutable journal or automatic rollback protection. A valid old snapshot remains valid; an ID is a content pin, not a person, MAC, freshness or authorization proof.

## Exact format and namespace

Records occupy root/public-reference-v1-<snapshotId>/. This prefix, distinct hash domain, purpose and references.json format keep them separate from encrypted-message-artifact payload/receipt records. The caller must still supply a dedicated public-reference root; no user/profile root is inferred or created.

references.json is UTF-8 without BOM or trailing newline and exactly JSON.stringify of the following ordered record:

    {"version":1,"purpose":"public-artifact-reference-snapshot","network":"xec-regtest","profile":"client-b","ids":[]}

The selected fixed context replaces the example context; ids preserves input order. The complete record is bounded to 2048 bytes. Empty ID arrays are valid. Reopening parses the bounded bytes, validates IDs, and requires byte-for-byte equality with the canonical record reconstructed for the bound context. Unknown versions, extra fields, alternate encodings/order/whitespace, invalid UTF-8, wrong context and invalid IDs refuse.

The snapshot ID is lowercase SHA-256 of the UTF-8 prefix finney-public-artifact-reference-snapshot-v1, NUL, network, NUL, profile, NUL, followed by the exact references.json bytes. No secret key or new encryption protocol is introduced.

complete.json is at most 512 bytes and exactly the following ordered canonical record, also UTF-8 without BOM/newline:

    {"version":1,"purpose":"public-artifact-reference-commit","network":"xec-regtest","profile":"client-b","id":"<snapshotId>","length":123,"sha256":"<SHA-256 of references.json>"}

The example length/digests are placeholders, not vectors. The final committed marker is an empty directory. Exactly committed, complete.json and references.json may exist in the record directory. All receipt fields/bytes, snapshot ID/hash/context, marker emptiness and directory identity must validate before get returns. This does not access or verify referenced ciphertext: inspectCommitted must separately revalidate actual artifacts later.

## Guarded storage and failure transitions

Construction lstat-checks each ancestor and root for directory type/nonzero identity, rejects symbolic-link/junction observations, and checks canonical realpath parity. Root device/inode identity is retained. Each operation rechecks root identity; record directory identities are checked before and after work. Regular files require one link and nonzero identity. Reads bound length before allocation, use O_NOFOLLOW where supplied by the platform, compare before/open/after identities and lengths, reject incomplete or invalid read counts, and recheck final path identity. Marker identity/emptiness and exact directory entries are checked again before returning.

For a new ID, put creates its record directory exclusively, then writes references.json and complete.json with exclusive wx creation, checks file identity/type/length, and fsyncs each file before closing it. It creates the final marker only after both writes and intermediate directory checks succeed, then performs complete read validation. Constructor never creates the root. There is no rename or overwrite path.

If the record directory already exists, put verifies the complete existing snapshot and returns the same ID only for identical canonical content. It does not rewrite files or markers. Partial, extra, missing, malformed or conflicting records refuse without repair, skip, deletion or internal retry. Any write/open/sync/close/final-check failure aborts that operation and preserves whatever was already created. Failure after marker creation may leave a complete snapshot even though put returned an error; do not infer either successful acknowledgment or rollback. A separately retained expected ID may later be checked explicitly, but no automatic retry/recovery is provided.

Errors are fixed Error messages/codes: REFERENCE_MAIN_REQUIRED, REFERENCE_INVALID_CONTEXT, REFERENCE_INVALID_IDS, REFERENCE_INVALID_ID, REFERENCE_UNSAFE_PATH, REFERENCE_ROOT_CHANGED, REFERENCE_DIRECTORY_CHANGED, REFERENCE_INVALID_LENGTH, REFERENCE_FILE_CHANGED, REFERENCE_INCOMPLETE, REFERENCE_CONFLICT and REFERENCE_IO_FAILED. Only locally branded validation errors retain their code. Other exceptions become REFERENCE_IO_FAILED without reading their message/stack/code. The sole mkdir EEXIST classification reads an own data code descriptor, never a getter or proxy. Error objects remain trusted-backend values; ordinary JavaScript stacks are not a renderer/wire contract and must not be forwarded.

## Evidence limits and focused test

These sequential checks mirror the existing store's guarded-filesystem approach; they are not an atomic path capability, complete race defense or immutable OS snapshot. Same-inode in-place concurrent modification and filesystem/OS behavior remain outside a complete concurrency guarantee. Trusted runtime intrinsics and synchronous filesystem/provider behavior are prerequisites. There is no locking protocol or containment of compromised same-realm code. Accepted byte/count bounds are not hard CPU/property-enumeration/I/O deadlines.

File fsync plus the marker does not establish directory metadata synchronization, power-loss/crash durability, OS-restart recovery, forensic erasure, exclusive-writer ownership, private-key/session recovery, authenticated state or rollback resistance. Node lstat/type/realpath checks are the implemented platform checks; exhaustive Windows reparse-tag/native-provider qualification is not established.

The adjacent public-reference-store.test.cjs accepts an explicit fresh absolute fixture directory and preserves all synthetic public evidence. The single planned host invocation has 12 named groups: ordered/empty/max reopen; deterministic no-rewrite; context/order/namespace separation; whole-input pre-IO validation; missing/partial/extra/marker corruption; schema/size/canonical/hash corruption; root/path guards; file identity guards; short-read/error behavior; write/marker interruption; exclusive-create/write/close faults; and final directory/marker checks. Real Windows filesystem behavior is separated from explicit stat/read/write fault doubles in each result row.

New store-object reopening is not an OS restart. Simulated ENOSPC, links, replacements and interruptions are not actual disk-full, privileged link creation, process-crash or power-loss evidence. CLI destination guards and the Electron process.type branch are inspected source behavior, not separately executed here. Read-access timestamps are excluded from fixture mutation comparisons. The actual invocation/result/runtime/hashes belong in the task packet; do not infer success from this contract. No old suite, app/build, native Signal, GUI/VM, network or funds operation is included.

Stop at candidate delivery for OM verification and focused independent review before commit. No integration, package, private recovery, owner risk acceptance or gate advancement follows from this candidate or its host tests.
