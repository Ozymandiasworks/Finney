# Offline local message preparation

Separate Windows x64 lab prototype under experimental only. It is not activated in A1.
Production Gate 1 remains blocked. Execution requires a bounded authorization and the admitted
offline lab. No real identities, funds, wallet data or secrets belong here.

The earlier Task2 proposal status and older test results below are historical. Current scoped
source and package evidence is summarized here; it does not establish full A1 acceptance. A later
changed-source package requires separate authorization, a fresh build ID and an exact manifest.

## Current status - 2026-11-13 (America/Chicago)

Backend API source integration commit: e759adfb09b3e0a38bb3927657a165127b158108.
It adds trusted-store inspectCommitted(ids) and rebinds only the exact store source hash in build.js.
One host Node v16.20.2 real-filesystem invocation on F passed 8/8 cases; independent review21 cleared
those exact bytes for source integration and a host-only handoff. The qualification harness, contract
and fixtures remain one-shot F artifacts, not portable repository tests. Their source and evidence
are pinned in F:/Finney/WORK/20261111_TWO_PROCESS_670970da/REVIEW_INPUTS/REVIEW21_CLEARED_METADATA_SOURCE_INTEGRATION_01_20261113_V1/source_manifest.json.

A separate portable regression now lives at experimental/message-artifacts/inspect-committed.test.cjs.
It requires a fresh absolute fixture-root argument and retains its synthetic fixtures. One host
Node v16.20.2 invocation against the committed store passed 8/8 (0 failed/skipped, 2597 ms).
These are the same eight behavioral cases as the preserved historical F qualification: two
focused invocations in this window, not 16 unique tests. The new test is not covered by review21
and adds no packaged, GUI/IPC or private-recovery qualification.

The last working VM package is 59741da6552a4418bc57a558a26cfea3, corresponding to prior source commit
8c520b17b2fcb3651c648cc09e28962e7974cf06 and old store SHA-256
e295c9c89cf04de6239cd20455a5cbf364ab953996b09815a94661aab625cd20.
Task86 observed the controlled host-pending, sharing-Disabled, then Enter sequence: h succeeded,
empty input returned INVALID_REQUEST, i succeeded, and history contained 2 rows after 3 of 20 attempts.
Parent PID3780 exited 0. Application-reported direct children PID7476 and PID1772 acknowledged shutdown
and had observed code-zero exits, no signals and no termination requests. These are scoped application
and host-projection observations, not independent OS/descendant/isolation or whole-alpha acceptance.
Original guest file hashes and a complete parsed result remain unmeasured. The preserved receipt is
F:/Finney/WORK/20261111_TWO_PROCESS_670970da/REVIEW_INPUTS/SINGLE_LINE_DISABLED_FIRST_PACKAGED_GUI_01_20261112_V1/OM_DELIVERY_VERIFICATION_V1.json
(2609 bytes; SHA-256 9084e8444349b4ab65dfd7490c994940685d62641c87cb1dbe902bb166ceb5a2).
No VM/API package build or GUI run has been performed for the new API source commit.

The fixed packaged human-use timings are 180 seconds worker idle, 600 seconds child/coordinator
lifetime, and 720 seconds collector timeout. Core 30-second idle/120-second lifetime defaults and
other short bounds are unchanged. All are cooperative; none proves hard OS/blocked-I/O deadlines,
erasure or crash durability.

For known IDs and the same root/context, the trusted store can integrity-read retained opaque bytes.
inspectCommitted returns only IDs, sizes and COMMITTED_CIPHERTEXT. It adds no retained-list discovery,
index/list persistence, decryption, private-key/session recovery, preparation-time verification,
delivery or durable outbox. Each application launch still creates a fresh run, keys and root; no
automatic cross-run restore is added.

There is no GUI/renderer/IPC bridge for inspectCommitted. The trusted worker owns the store; paths,
the raw store, Node capabilities and keys must not be exposed to the renderer. GUI work remains
owner-controlled; a future reviewed bridge and changed-source build are separate work. No replay of
unchanged typing, transfer, VM-native smoke or full suites is recommended. A fresh build ID is needed
only if a later changed-source build is authorized. Gate 1 remains blocked and A1 incomplete.

## Behavior and limits

Launch the packaged FinneyLocalPreparation.exe with **no application arguments** in the
existing admitted standard-account offline lab. No configurable network/profile/recipient exists.
The window accepts short synthetic text and offers Prepare locally. Trusted main uses the
unchanged Task1 coordinator to own exactly two directly launched Node client processes. Each
child provisions one independent volatile Signal endpoint and artifact store. The coordinator
captures each public fixture identity pin, exchanges public bundles, forwards exact committed
ciphertext, and checks recipient plaintext equality before returning verified metadata. The
app bridge fixes the sender to client-a and returns only artifact ID, ciphertext length and a
local verification flag. The existing preload, renderer, input clearing and history stay unchanged.

Prepared in this window retains at most 20 successful artifact references in renderer memory/DOM.
Each row shows its sequence, full artifact ID, ciphertext byte count and Verified locally at
preparation. A later failure updates the latest-attempt status without removing earlier rows.
The separate submission-attempt counter counts actual local bridge calls, not the main-process
quota; LIMIT or CLOSED disables further submissions without inflating that counter to 20.
No input text is retained in history. The list is temporary and disappears on close. Its verification
label records the preparation-time comparison only, not current disk integrity, recovery, delivery,
authentication of a person or a durable outbox. Only bounded public fixture data, plaintext and
ciphertext cross the inherited parent/child IPC channels. Closing loses the clients' volatile state.

This is a local native API and storage experiment with two synthetic client processes.
Fixture pins bind generated keys, not actual people, contacts or wallet addresses. There is no
external send/delivery operation, stamp, wallet, transport, recovery protocol or spending authority.
Private keys, private prekeys and session records stay inside their owning child; no private-state export or
disk persistence is added. A fresh application run does not restore prior clients or keys. Retained
opaque ciphertext can be integrity-read for known IDs/root/context; that is not decryption or
private-key/session recovery. Failures preserve partial ciphertext and produce fixed codes only.
There is no automatic retry, rollback or deletion.

The bootstrap bridges prepare(text) to coordinator.exchange('client-a', text), and forwards the
coordinator's idempotent asynchronous close result. Window close and before-quit seal admission
synchronously and wait for that result. Normal completion requires acknowledged shutdown and
observed code-zero exit for both directly owned clients. Fault cleanup retains distinct forced
termination and unobserved-exit fields. A bounded metadata report is flushed before app exit;
its app-only 10-second reporting cap changes none of Task1's limits. The record does not prove
later Electron termination or descendant containment. Startup cancellation, child/IPC failure,
idle/lifetime expiry and ambiguous delivery release no late success and never reopen the pair.

Task1 core defaults remain unchanged: 20 attempts, one exchange in flight, 23 requests per child,
10-second request/operation/send deadlines, 30-second child idle, 120-second lifetime and 3-second
exit observation phases. The packaged human-use overrides are the 180-second idle and 600-second
lifetime values stated above; other short bounds remain unchanged. Empty input is refused before
preparation; it still consumes the existing preload/UI attempt budget. Waits beyond the packaged
child idle window can end this short-lived experiment.

Main and sandbox preload independently enforce 20 calls (including invalid admitted calls),
one in flight without a queue, well-formed Unicode and both 1,024-code-unit and 1,024-byte limits.
Main validates the live owned contents, exact current parentless frame and exact document URL.
The only channel is finney:local-preparation:prepare. The only bridge operation is prepare(text).
Main checks authorization before counting and exact request descriptors before invoking the adapter.
Its budget counts busy and invalid admitted requests; only admitted valid nonbusy calls reach the
adapter's separate defensive budget. One request is not counted twice within either budget.
Main returns fixed CLOSED, DENIED, LIMIT, BUSY or INVALID_REQUEST records. The unchanged preload
also retains PREPARATION_FAILED for bridge errors or invalid responses.
The renderer uses textContent; no input is placed in logs, metadata or general storage.
Reference cleanup does not promise native cancellation, deterministic memory zeroization,
JavaScript-string erasure, paging cleanup or forensic erasure.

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
then the exact empty new tree before native loading. Only after that unchanged inspection does
main create distinct artifacts\client-a and artifacts\client-b subroots for the pair. Both use
xec-regtest context and their corresponding fixed client-a/client-b artifact profile.
Missing base/parents, denied reads or provider
errors refuse startup. The unchanged retained phase is additionally used immediately before
each worker fork and during each worker's admission, as specified in TASK2_PACKAGING.md.
Its inherited Chromium network-service exception is limited to actual Cache, Network and
Shared Dictionary subtrees; the artifact tree and its granting ancestors receive no exception.

The unchanged native-route/window guards are reused. The locally adapted session policy allows
only the exact GET document/script/stylesheet tuples; default session requests are all denied.
Assets are bundled in memory, CSP denies other sources, and the fixed sandbox preload exposes
no raw IPC, paths, ciphertext or keys. There is one nonpersistent renderer partition.
The general native/process routes close after fixed PowerShell boundary inspection and before
client loading or window activity. Trusted main retains only the fixed inspector and the sealed
two-launch worker factory captured before that closure. No renderer capability is added.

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
do not repeat it. A changed-source package/check needs a separate bounded authorization; unchanged
native or input qualification is not replayed to reconfirm old passes.

The builder uses installed Electron 44.3.0 and the exact observed libsignal-client 0.102.1
package, entry and Windows x64 native binary hashes. It explicitly includes the already locked
google-protobuf 3.19.1 package, with observed manifest and runtime-entry pins, because the unchanged
generated relay payload imports it. It discovers only those packages' installed runtime dependency
closures (only Windows x64 prebuilds), preserves their installed relative layout and validates ranges.
A missing optional/peer package currently refuses rather than guessing a replacement.
No npm/yarn install, native rebuild, dependency upgrade or publishing is performed. Effective OS
outbound denial remains required even for offline packaging. electron-builder and semver must
already be installed; no fallback/download is authorized.

Output: dist/local-message-preparation/builds/<build-id>/{application,package,package-hashes.json}.
The executable is FinneyLocalPreparation.exe, with a distinct application ID and existing restrictive
fuses. All native dependency files are unpacked under their original node_modules layout.
The manifest hashes staged inputs, discovered manifests, executable, ASAR and every packaged file.
The four unchanged peer core/adapter files, three supporting Signal profile/bundle/store files,
and generated relay_pb.js are staged at their original relative paths with exact raw source pins.
Pins require those reviewed bytes, including line endings; an old guest CRLF copy is not substituted
for the pinned host relay source. The explicit AsarPackager route still compiles every staged file
without pruning; source/archive/unpacked comparisons and the existing runtime/fuse guards remain.
No dependency manifest or lockfile changes are made.

Task2 additionally pins the unchanged coordinator/protocol/worker, retains Task1's Node path,
version and executable hash, and stages an exact physical resources/finney-worker closure for
plain Node. Its manifest is anchored inside app.asar and checked before each fork and in each
child; synchronous module hooks refuse out-of-manifest code loading. A generated worker-only
package.json fixes CommonJS package scope without changing the repository's dependencies.
Main and launcher inputs still reject all forbidden environment overrides. The fixed
plain-Node worker alone recognizes the exact `ELECTRON_RUN_AS_NODE='1'` artifact
added by Electron 44.3.0's fork wrapper; wrong values, case variants and other
forbidden names remain refused. Runtime, executable hash, package, argv and channel
checks are retained. The focused nonnative regression does not prove actual
Electron/worker startup. The worker layout, separate admission contract and review
obligations are in TASK2_PACKAGING.md.
Historical packages, manifests, shortcuts and the earlier pending VM milestone remain unchanged.

Build refuses if the unpacked closure differs. The bounded later peer-package observation is
summarized above. Any future changed-source build must produce a fresh package-hashes.json covering
its actual source and runtime closure. The old V4 manifest and archive below identify V4 only. Its
closure, packager, native dependency/ASAR and Electron ABI evidence does not generalize to other
packages or faults; the later peer-package observation has only its separately stated scope.

The one-launch packaged collector verifies the recorded package hashes/fuses and preserves raw
bounded stdout/stderr plus a result record. The operator enters synthetic text and closes normally.
It does not inject renderer scripts or add a privileged test IPC. The 720-second cooperative
collector timeout or output overflow is inconclusive; timeout preserves the process for inspection
and never kills it.
Its readiness line is application metadata, not independent boundary or positive-UI evidence.

## Historical contract evidence and remaining validation groups

The eight earlier same-key mock/source contract tests passed in a pinned Node v24.19.0 guest run
(8 tests, 0 failures). Their stale backend fixtures/assertions are now adapted to the trusted adapter
and have not been rerun for this integration. They use injected doubles and do not prove native,
packaged or provider behavior. The seal/open sequences in the historical descriptions below refer
to that earlier backend, not the current peer preparation pipeline.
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

The preserved historical same-key V4 build 4bb64e62154f87cdd259ece1545cd054 exited 0 with 419 archive entries,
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

Run with explicitly selected Node v24.19.0 only after authorization. The original case drives the actual
renderer source with a small DOM/bridge double through success A, a fixed-code failure and success B.
It checks retained ordered metadata, cleared inputs including markup-looking text, actual attempt
counts, single-pending behavior and truthful early LIMIT/CLOSED exhaustion. This mock evidence does
not establish native encryption, persistence, delivery, packaged behavior or effective isolation.

Task2 adds a composed renderer/preload/policy/bootstrap/coordinator case for `h`, empty, `i`,
using process doubles. It checks exactly two preparations, two ordered metadata records, three
UI attempts and cleared submitted input. The explicit pure-only runner also covers shutdown and
worker admission without importing the guest-gated contract or packaged collector:

    node --test-reporter=tap experimental/local-message-preparation/test/pure.cjs

## Peer integration evidence boundaries

The unchanged two-client native core fixture passed once on 2026-11-10 at 18:17Z against
commit a4095fd0bf26117b6250e692c600216d9797169a (1 test, 1 pass, 0 fail, skip or cancel).
Its evidence remains outside this repository in the workspace parent at
FINNEY_CONTROL/REPORTS/BUILDER/2026-11-10_TWO_CLIENT_SESSION_V3_NATIVE_FIXTURE_02_V1.md.
The unchanged pure preparation-adapter test passed once at 18:39Z on the same date under
Node v24.19.0 (1 test, 1 pass, 0 fail, skip or cancel). That test uses endpoint doubles and
does not provide native cryptography evidence. Neither result exercised this window integration.

The earlier in-process window's focused pure integration test passed once on 2026-11-10 at 19:16Z under
Node v24.19.0: 1 test, 1 pass, 0 failures, skips or cancellations. All six changed
JavaScript files passed one syntax check each. No repair or test rerun was needed.
This is host mock evidence only; the adapted historical contract suite remains unexecuted.

    node --test --test-reporter=tap experimental/local-message-preparation/test/peer-window.test.js

That historical single case imported only the pure bootstrap, policy and adapter plus Node test utilities.
Endpoint doubles covered independent addresses/stores and copied pins before binding, authorized
main-frame/request admission, metadata-only success, limits, terminal failure, and shutdown during
each awaited creation, binding and preparation stage. It imported no client, native package,
profile, filesystem store or Electron application. That pure case supplies no packaged/UI/native
execution, actual recovery, effective isolation or independent boundary-review evidence.

Task2 replaces that bootstrap-specific test with coordinator/process-double cases. The historical
counts above are preserved evidence for the older code. The proposal's HANDOFF.md and TEST_RESULTS.txt
do not by themselves qualify a later Windows package; the scoped later observation is summarized above.
