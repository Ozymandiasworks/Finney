# Bundled keyless backend storage lifecycle

scripts/test-backend-lifecycle.cjs is a controller-invoked Windows x64 diagnostic
against the genuine CommonJS backend library and its admitted native LevelDB runtime.
It creates only disposable database metadata. It changes no production method,
package, lockfile, GUI or application startup.

## Invocation and ownership

The existing controller supplies a protected artifact/runtime, its previously
recorded SHA-256, an absent absolute fixture directory outside the library directory,
and a present owned parent. Use the verified Node 24.19.0 executable:

~~~text
node scripts/test-backend-lifecycle.cjs --bundle <absolute library> --sha256 <recorded 64-hex SHA-256> --fixture-root <absent absolute directory>
~~~

The arguments are ordered and mandatory. The fixture checks regular-file/hash and
directory state sequentially; these are not atomic authentication, complete path
race protection or a hash of external dependencies. The controller verifies the
genuine runtime closure, environment and protected ancestors before execution.

The fixture creates its root and the two store parents exclusively, without
recursive mkdir, replacement or cleanup. It retains every database file. Imports
evaluate the real library and external packages, including the native Level loader;
no fake module, require hook, NODE_PATH or method patch is introduced.

The controller must enforce a 30-second owned-process limit plus five-second output
drain, preserve raw stdout/stderr and require natural exit 0 with complete capture.
No timer in the fixture claims to enforce a hard timeout or observe descendants.
Use child-only F: TMP/TEMP and cache disable, with the same environment admission as
the qualified backend runtime. No PowerShell policy or Windows privilege change is
part of this diagnostic.

## Three cases

1. keyless-open-and-construct: await real message/wallet Open, load the empty wallet
   through its public loadData method, and construct keyless testnet Wallet and
   RelayClient objects. Verify their public relationships, empty cache, absent
   identity/xpriv/Chronik state and zero address counts. The inert URL is
   https://finney.invalid; no initialization or network method is called.
2. accepted-metadata-write-drains-before-close: accept mostRecentMessageTime with
   fixed synthetic timestamp1234567890 and request both store closes before awaiting
   that write. Observe the write and both Close results; the accepted write must
   return the exact timestamp.
3. new-instances-reopen-retained-state: create NEW store objects at the two retained
   locations, await Open and wallet loadData, read the exact message timestamp and
   empty wallet map, then await both new stores' Close results.

The wallet cache is intentionally empty and no UTXO records or private keys are
created. This does not qualify recovery/deserialization of real wallet outpoints.
Reopening new instances in one process is not an OS process crash/restart test.

## Failure and closure reporting

Owned store instances are tracked separately from application objects. Each fixture
Close is requested at most once, with its resolved/rejected outcome retained.
On failure, dependent cases stop. Cleanup calls only still-owned instances whose
Close has not been requested. There is no silent success or retry of a failed close.
Source Open implementations perform their own cleanup on failure; the fixture does
not retry that cleanup and reports it as unconfirmed, preserving any cleanupError.
Those failure branches were reviewed as source and were not fault-injected here.

The JSON result includes attempted/completed case counts, the primary error, closure
outcomes and unconfirmed source cleanup. PASS requires all three cases and four
successful public Close outcomes. The controller additionally requires the observed
natural process exit and complete capture; a printed PASS alone is insufficient.

## Actual Windows result

One invocation on 2026-11-19 at07:02Z passed all three cases with Node24.19.0.
The owned process PID15692 exited naturally0 in2.3153227seconds. Capture completed,
stderr was empty and all four public Close calls reported PASS. The library was
389852bytes, SHA-256
da50f320fc3ef69e2c1fe73ab1c7a327776048a39f6f5103672b39c9892796ad.

Evidence and retained databases are under:
F:/Finney/WORK/20261111_TWO_PROCESS_670970da/HANDOFFS/OM/BACKEND_KEYLESS_LIFECYCLE_20261119_V1.

This result covers real host native storage composition and one accepted metadata
write across graceful closure/reopen. Explicit effect fields describe fixture
actions and local state checks, not independent system-wide IO/network observation.
No setXPrivKey, init, listener/Chronik polling, key/profile, payment/stamp/signing,
send/receive, broadcast, GUI/VM or Finney application invocation occurred.
It is not custody, crash recovery, whole-app or independent alpha acceptance.

## Diagnostic error-detail correction

A subsequent diagnostic-only correction exports the actual error formatter behind
a require.main entry guard. Known source-provided cause, cleanupError,
operationError and per-database close errors are retained, together with operation
and close-state fields. Cycles and a four-level detail limit are explicit.
Only the known own data fields are followed; this is not a generic error serializer
and cannot recover details that a production helper did not expose.

scripts/test-backend-lifecycle-errors.cjs imports that formatter directly, without
running the fixture main or importing the backend/Level/Signal packages. One Windows
Node24.19.0 invocation passed four pure groups: simple/primitive errors, combined
open/cleanup causes, wallet operation/close details, and cycle/depth bounds.
The owned process exited naturally0 in0.2499665seconds with complete capture and
empty stderr.

The three native cases above were executed against the exact dc9ab29d version,
preserved in Task157/source-delta. Their main case body is byte-identical after
this error-reporting/entry-guard correction. The changed whole-file bytes were
not given a second native run; the four formatter groups are separate unit evidence,
not another native or recovery acceptance result. Task158 retains exact source,
process and comparison records under:
F:/Finney/WORK/20261111_TWO_PROCESS_670970da/HANDOFFS/OM/LIFECYCLE_DIAGNOSTIC_ERROR_DETAILS_20261119_V1.
