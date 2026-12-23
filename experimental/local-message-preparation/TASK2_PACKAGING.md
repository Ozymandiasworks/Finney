# Task2 packaged client boundary — proposal for OM / Work review

This is proposed source, using Task1 as accepted drafting input. It is not security
clearance, an integrated repository revision, Windows execution approval, or evidence
that native IPC, packaging or the UI ran. The existing pending peer-window VM
milestone and historical packages/shortcut are unchanged.

## Execution layout and launcher

The application must remain at the fresh build's exact, canonical location:

`C:\FinneyA1Lab\source\dist\local-message-preparation\builds\<buildId>\package\win-unpacked`

| Location relative to that package | Purpose |
| --- | --- |
| `FinneyLocalPreparation.exe` | Pinned Electron 44.3.0 shell; existing restrictive fuses. |
| `resources/app.asar` | Main, unchanged renderer/preload, Task1 coordinator and the authoritative worker manifest. |
| `resources/app.asar.unpacked/node_modules/` | Existing unpacked dependency closure; existing archive comparison remains. |
| `resources/finney-worker/worker-manifest.json` | Exact copy of the manifest anchored inside ASAR. |
| `resources/finney-worker/package.json` | Fixed generated CommonJS package scope; no dependencies added. |
| `resources/finney-worker/experimental/local-message-preparation/app/` | New worker entry/admission plus unchanged run inspector. |
| `resources/finney-worker/experimental/two-process-session/` | Unchanged Task1 worker and protocol. |
| `resources/finney-worker/experimental/two-client-session/` and supporting source paths | Unchanged endpoint, payload, store and public-bundle implementation. |
| `resources/finney-worker/node_modules/` | The same complete installed Signal/protobuf runtime dependency closure, with every included byte hashed. |

Plain Node reads physical worker files. No Node worker path traverses ASAR, and
relocating the package is refused. Main uses Electron's built-in `original-fs` for
physical admission and its normal ASAR-aware `fs` only for the intentional manifest
read inside the archive. There is no global `process.noAsar` change.

The Node launcher retains Task1's exact identity:

- `C:\Program Files\nodejs\node.exe`
- `v24.19.0`, Windows x64
- SHA-256 `3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237`

Main captures `fork` before the unchanged general native-route guard runs. Its sealed
factory permits only client-a then client-b, with at most two attempted launches.
An attempted failure burns admission. The fixed entry receives exactly three
application arguments: the ASAR-derived manifest digest, main-owned run ID and
main-owned endpoint label. The launcher supplies empty `execArgv`, an unchanged
environment copy, ignored standard streams, one inherited JSON IPC channel, fixed
worker cwd, no shell, no detached launch and no restart. Electron 44.3.0 already
wraps the captured `fork`: it adds exactly `ELECTRON_RUN_AS_NODE='1'`, including
when the fixed external Node `execPath` is supplied. The renderer selects none of
these. This marker does not select an executable or enable an Electron fuse.

## Exact package closure

The builder keeps the original archive tool pins, exact ASAR recompilation,
source/archive/unpacked comparisons, native pins, installed dependency traversal,
fresh directory checks, fuse restrictions and final package hash inventory. It adds
hard pins for the supplied Task1 coordinator, worker and protocol, and retains
Task1's libsignal declaration-file pin. It neither installs nor downloads anything.

Every worker source and dependency file is copied from verified staged bytes into
a new physical tree. A generated manifest records all hashes and the build/Node
identity. Its identical bytes are staged inside ASAR and beside the worker; the
manifest is separately hashed to avoid a self-hash cycle. The final package record
contains the full worker manifest and digest in addition to the existing inventory.

Before each fork, main checks the exact physical file/directory set, canonical
paths, regular single-link files, manifest digest, all content hashes, fixed package
location, executable pin, offline evidence and retained run boundary. The child
repeats package, runtime and run admission before endpoint/native imports. Modified,
extra, missing, linked or redirected worker files cause refusal.

The child installs a synchronous `node:module.registerHooks` resolve guard before
loading Task1's worker and the native package. Subsequent CommonJS/ESM resolution
admits only Node builtins or canonical, single-link, hash-matching files present in
the worker manifest. Ancestor/global package fallback, data/network module URLs
and URL query/fragment variants are refused. The generated worker package metadata
also prevents inheriting the loose checkout's package type. No loader flags or
new dependencies are added. The sole worker environment allowance is the exact
launcher artifact specified below. Missing hook support fails
closed. This mechanism is a code-loading restriction for trusted modules, not an
OS sandbox for malicious code or a claim about native DLL loading.

API reference used for this proposal: [Node v24.19.0 module hooks](https://nodejs.org/download/release/v24.19.0/docs/api/module.html#moduleregisterhooksoptions).
The actual hook behavior was tested only with nonnative fixtures on Linux Node
v24.22.1. Compatibility with the pinned Windows native dependency remains unexecuted.

## Separate app-worker admission: explicit differences from Task1 fixture

The original Task1 `native-admission.js`, fixture entry and integration entry are
unchanged and unused by the app. Their loose-checkout contract is not claimed to
hold for a bundled worker.

| Fixture contract | Proposed app-worker contract |
| --- | --- |
| Node coordinator at the loose source root; rejects Electron | Existing packaged Electron main owns the unchanged pure coordinator; no inherited Node parent channel. |
| Fixed loose child entry, two argv entries | Fixed package-bound worker entry, five argv entries including digest/run/endpoint; strict validation. |
| `requireGuest('offline')` and retained A1 profile inspection | Same offline execution-approval fields, plus the existing app run's retained ACL/firewall inspection. No retained A1 profile acquisition or fabricated `profile.js`. |
| Fresh fixture artifact directory | Existing main-created, initially empty `runs\<runId>\artifacts\client-a` or `client-b`; child checks assignment against launch identity. |
| Existing native/source pins | Same reviewed core bytes and native pins plus complete package manifests and module-resolution restriction. |

The build's existing `requireGuest('offline')` remains unchanged. At packaged runtime,
the separate admission reads the existing `C:\FinneyA1Lab\execution-approval.json`;
it creates no control records or approvals and changes no ACL, firewall or policy.
It preserves the original isolation fields and tightens path/file checks. Main
admission and launcher options reject all caller-provided `FINNEY_`, `ELECTRON_`,
`NODE_`, `CHROME_` and `CHROMIUM_` names, including `ELECTRON_RUN_AS_NODE`. Only
the fixed plain-Node app worker recognizes the exact name `ELECTRON_RUN_AS_NODE`
with string value `1` added by Electron's fork wrapper. Wrong values, nonstrings,
case variants and every other forbidden name are refused. All package, runtime,
Node hash/version, argv, entry and channel checks remain required. This is not
a general environment exception or proof of marker provenance in isolation.
Neither boundary scrubs the Node environment to obtain admission.
If the pinned Node IPC bootstrap exposes an internal `NODE_` variable to user code,
admission refuses; report that compatibility issue to OM without an exception.

The wrapper behavior is supported by the versioned [Electron 44.3.0 fork source](https://raw.githubusercontent.com/electron/electron/v44.3.0/lib/node/init.ts).
The R17-C1 regression models that transformation and child environment enumeration
without Electron, actual fork or worker admission. It cannot establish packaged
startup: the later authorized run must observe worker startup and cleanup.

The unchanged PowerShell inspector is reused in `retained` mode immediately before
each fork and during each child's admission. Its existing fixed PowerShell
environment is distinct from the untouched Node environment. These checks launch
short-lived inspection subprocesses. The coordinator owns only the two Node
client handles; it does not claim control over inspection/native descendants.

## Lifetimes, shutdown and remaining review

Task1 limits are unchanged: 20 attempts; one pending exchange; 23 requests per
child; 10-second parent request, child operation and response-send limits; 30-second
child inactivity; 120-second lifetime; 3-second graceful and forced-exit observation
phases. Inspection/hashing/native startup can consume these budgets. Slow Windows
qualification must fail closed; this proposal does not lengthen deadlines or restart.
Timers still cannot preempt a blocked JavaScript/native event loop.

Main's new close barrier seals admission synchronously and awaits the same Task1
cleanup promise. Shutdown ACK, observed exit, forced termination request/acceptance
and unconfirmed exit remain separate. Main flushes one bounded lifecycle metadata
record, with a separate 10-second app reporting deadline after child cleanup. A
missing/rejected lifecycle report cannot be represented as zero live children.
Normal application exit is requested only after confirmed normal client cleanup;
fault or unconfirmed cleanup requests failure exit. The later collector must
independently observe Electron exit. No descendant or forensic-erasure claim is made.

Work's targeted review must assess the new fixed launcher, sidecar/ASAR trust
anchor, original-fs usage, module hook, app-specific evidence substitution and argv,
strict environment compatibility, repeated inspector startup budget, shutdown
termination authority, and handling of unconfirmed direct-child exits. Hash checks
do not defeat hostile same-account file races or native pre-main effects. IPC
message limits apply after Node frame decoding. Existing lab isolation and external
observation remain necessary. No Windows/native/packaging result is asserted here.
