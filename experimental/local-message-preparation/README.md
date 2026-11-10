# Offline local message preparation

Separate Windows x64 lab prototype under experimental only. It is not activated in A1.
Production Gate 1 remains blocked. Execution requires a bounded authorization and the admitted
offline lab. No real identities, funds, wallet data or secrets belong here.

## Behavior and limits

Launch the packaged FinneyLocalPreparation.exe with **no application arguments** in the
existing admitted standard-account offline lab. No configurable network/profile/recipient exists.
The window accepts short synthetic text and offers Prepare locally. One fresh in-memory
libsignal receiver seals bytes under finney-local-message-preparation-v1. Main stores those
exact bytes, reopens and compares them, opens the reopened bytes and compares the plaintext.
Only artifact ID, ciphertext length and a local verification flag cross IPC. The input is cleared.

Prepared in this window retains at most 20 successful artifact references in renderer memory/DOM.
Each row shows its sequence, full artifact ID, ciphertext byte count and Verified locally at
preparation. A later failure updates the latest-attempt status without removing earlier rows.
The separate submission-attempt counter counts actual local bridge calls, not the main-process
quota; LIMIT or CLOSED disables further submissions without inflating that counter to 20.
No input text is retained in history. The list is temporary and disappears on close. Its verification
label records the preparation-time comparison only, not current disk integrity, recovery, delivery,
an authenticated session or a durable outbox. Nothing is sent; closing loses the receiver key.

This is a local native API and storage experiment. There is no authenticated Signal session,
send/delivery operation, stamp, wallet, transport, recovery protocol or spending authority.
The key is never serialized. Closing loses it; retained artifacts are not recoverable in a new run.
Failures preserve partial ciphertext and produce fixed codes only. No automatic retry or cleanup.

Main and sandbox preload independently enforce 20 calls (including invalid admitted calls),
one in flight without a queue, well-formed Unicode and both 1,024-code-unit and 1,024-byte limits.
Main validates the live owned contents, exact current parentless frame and exact document URL.
The only channel is finney:local-preparation:prepare. The only bridge operation is prepare(text).
Failure codes are CLOSED, DENIED, LIMIT, BUSY, INVALID_REQUEST and PREPARATION_FAILED.
The renderer uses textContent; no input is placed in logs, metadata or general storage.
Plaintext byte buffers are cleared best-effort. JavaScript strings, native memory, paging and
forensic erasure are not covered by that cleanup.

## Fixed boundary

Base: C:\FinneyA1Lab\local-message-preparation
The base and its runs directory must already exist as trusted standard-account-owned directories,
with the required inherited restrictive ACLs. Their provisioning and current canary/isolation
evidence are execution prerequisites; this application changes no ACL, firewall or account.
It does not inspect or acquire A1 retained profiles. The existing build/test guest admission
does inspect A1 boundary metadata; it does not run private-state smoke or modify those profiles.

Every launch exclusively creates runs\<random-32-lowercase-hex>\chromium and sibling artifacts.
Existing runs and partial state are never reused, reset, deleted or repaired. The fixed inspector
checks ancestors, local NTFS, owner/ACL/reparse state and active outbound denial before creation,
then the exact new tree before native loading. Missing base/parents, denied reads or provider
errors refuse startup. The retained phase is for later bounded evidence collection only.
Its inherited Chromium network-service exception is limited to actual Cache, Network and
Shared Dictionary subtrees; the artifact tree and its granting ancestors receive no exception.

The unchanged native-route/window guards are reused. The locally adapted session policy allows
only the exact GET document/script/stylesheet tuples; default session requests are all denied.
Assets are bundled in memory, CSP denies other sources, and the fixed sandbox preload exposes
no raw IPC, paths, ciphertext or keys. There is one nonpersistent renderer partition.
The native/process routes close after fixed PowerShell boundary inspection and before libsignal
loading or window activity. No diagnostics/private-state module is imported.

These application checks do not prove absence of native pre-main effects or hostile same-account
races. The approved stock-launch exclusions remain exclusions. Later qualification must observe
ordinary startup and descendants, current effective isolation/egress and actual paths. Unexpected
writes outside the protection tree, native forwarding requirements, dropped observations or failed
controls block acceptance. File sync/readback is not Windows directory or power-loss durability.

## Future commands, only after separate execution authorization

Run from C:\FinneyA1Lab\source with the pinned installed Node v24.19.0:

    node --test --test-reporter=tap experimental/local-message-preparation/test/contract.test.js
    node experimental/local-message-preparation/build.js <fresh-32-lowercase-hex-build-id>
    node experimental/local-message-preparation/test/packaged-smoke.js <that-build-id>

These commands are documentation, not execution approval. The Node native smoke already passed;
do not repeat it. A new packaged Electron native check is distinct.

The builder uses installed Electron 44.3.0 and the exact observed libsignal-client 0.102.1
package, entry and Windows x64 native binary hashes. It discovers only that package's installed
runtime dependency closure (only Windows x64 prebuilds), preserves the installed relative layout and validates declared ranges.
A missing optional/peer package currently refuses rather than guessing a replacement.
No npm/yarn install, native rebuild, dependency upgrade or publishing is performed. Effective OS
outbound denial remains required even for offline packaging. electron-builder and semver must
already be installed; no fallback/download is authorized.

Output: dist/local-message-preparation/builds/<build-id>/{application,package,package-hashes.json}.
The executable is FinneyLocalPreparation.exe, with a distinct application ID and existing restrictive
fuses. All native dependency files are unpacked under their original node_modules layout.
The manifest hashes staged inputs, discovered manifests, executable, ASAR and every packaged file.
Build refuses if the unpacked closure differs. Actual closure availability, packager exclusions,
native dependency/ASAR resolution and Electron ABI were exercised only by the recorded V4 build
and single synthetic operation below; that evidence does not generalize to other packages or faults.

The one-launch packaged collector verifies the recorded package hashes/fuses and preserves raw
bounded stdout/stderr plus a result record. The operator enters synthetic text and closes normally.
It does not inject renderer scripts or add a privileged test IPC. Five-minute timeout or output
overflow is inconclusive; timeout preserves the process for inspection and never kills it.
Its readiness line is application metadata, not independent boundary or positive-UI evidence.

## Eight finite validation groups

The eight existing mock/source contract tests passed in one earlier pinned Node v24.19.0 guest run
(8 tests, 0 failures). They use injected doubles and do not prove native/packaged/provider behavior.
The requirements below include unexecuted scenarios; they are not eight completed qualification groups.
Existing artifact-store and native results retain their original scope.

1. Pinned native call: existing Node smoke and exact binary evidence are available. Planned contract
   assertion checks package/call wiring only. Future packaged seal/open with Electron 44.3.0 and
   pinned binary identities is required; native failure must not silently fall back to a double.
2. Positive path: injected sequence verifies exact seal/put/get/open ordering and metadata-only return.
   Future real UI entry must produce an artifact, local success, cleared input and truthful labels.
   Correlate stored bytes with the reopened/opened path under independently reviewed source.
3. Failure ordering: injected seal, ciphertext bound, put, get, ciphertext comparison, open and plaintext
   comparison failures return no success and preserve any existing artifact. Real disk/provider faults
   remain separate; do not reset or repair fixtures to pass.
4. Request/limits: exact shape, extra/missing fields, version/type, Unicode, two length bounds,
   overlap and call 21. Independently verify preload and main; no queued execution.
5. Sender: foreign contents, null/stale/subframes, query/fragment/alternate URL and closing window.
   Contract doubles establish rejection logic; later forged-frame packaged observation is separate.
6. Packaged boundary: actual preferences/fixed preload, CSP/assets, navigation/popup/permission/
   download and network denial with independent observers and current effective OS/canary evidence.
   Status strings, mock guards and end-state snapshots alone do not establish absence.
7. Storage/bootstrap: actual reparse/foreign ACL/provider errors, root replacement, incomplete/
   conflicting/tampered records, existing run/build output and disk-full failures. Check the Chromium
   ACL exception never reaches artifacts. Existing store tests are not repeated by the contract suite;
   new actual path/provider fixtures require a bounded execution handoff, isolated copies and no cleanup.
8. Lifecycle: normal close and relaunch with new run/key, retained ciphertext and incomplete records,
   no app plaintext/key files/logs, unchanged A1 source/config/profiles/archives. Synthetic-content
   inspection and observer evidence must distinguish application behavior from OS persistence.

## Recorded evidence and readiness telemetry

The preserved V4 build 4bb64e62154f87cdd259ece1545cd054 exited 0 with 419 archive entries,
408 unpacked files and all source hashes matching. Its manifest SHA-256 is
0323fd50583305e34e2439b710822d825d119f9d142ae5dc1fe09b73e7b48344.
One packaged synthetic hi operation produced a 51-byte encrypted artifact, reported local comparison
verified, cleared the input and closed normally with application and collector exit 0. Retained
receipt metadata matched. This is one bounded functional observation of V4, not a full-alpha,
paid messaging, authenticated session, wallet, custody, network-isolation or power-loss acceptance.

The original readiness record reported preloadFixed:false and omitted devTools. Review 8 traced
this reporting assumption to Electron 44.3.0 SaveLastPreferences: that selected native snapshot
omits preload, preloadURL and devTools. The old record and package remain unchanged; they are not
rewritten as runtime security passes. No alternate preload or enabled DevTools was demonstrated.

Readiness preferences version 2 separates configured scalar settings captured before construction
from selected native-reported evidence. Every reported field has own-property presence, type and
an explicit value or unknown/not-reported state. Missing fields never inherit configured values.
Unexpected preload/preloadURL strings are limited to 1,024 characters with original length and
truncation metadata. Comparisons are match/mismatch only for complete, interpretable drive-absolute
Windows path strings, using exact string equality. Other representations, including file URLs,
remain unknown; no URL conversion or path normalization supplies a pass. Constructor configuration
is not independent evidence of effective runtime behavior.

Three focused pure reporting regression cases cover absence, typed separation and
mismatch/wrong-type/truncation. Run with an explicitly selected Node v24.19.0:

    node --test --test-reporter=tap experimental/local-message-preparation/test/readiness-evidence.test.js

These three cases passed once on host Node v24.19.0 (3 tests, 0 suites, 3 passed, 0 failed,
skipped, cancelled or todo). This is pure unit evidence only. A later metadata-only run of package
7e4f8df2c4f1ca4823212b2795eb2610 recorded preferences version 2 and application/collector exit 0.
Missing native preload, preloadURL and devTools fields remained not-reported/unknown. No text or
Prepare operation was performed in that run. Independent whole-runtime/OS isolation, unreported effective preferences and broader
path/provider/lifecycle obligations remain open. No gate or finding is closed by this experiment.

## Focused renderer history regression

    node --test --test-reporter=tap experimental/local-message-preparation/test/preparation-history.test.js

Run with explicitly selected Node v24.19.0 only after authorization. This new test drives the actual
renderer source with a small DOM/bridge double through success A, a fixed-code failure and success B.
It checks retained ordered metadata, cleared inputs including markup-looking text, actual attempt
counts, single-pending behavior and truthful early LIMIT/CLOSED exhaustion. This mock evidence does
not establish native encryption, persistence, delivery, packaged behavior or effective isolation.
