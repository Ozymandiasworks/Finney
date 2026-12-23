# Finney two-process milestone — source handoff

**Status:** proposed code for the Operations Manager's process-boundary decision;
Builder integration and Windows-native execution remain pending.

## Baseline and scope

Read `CHAT_HANDOFF_CONTEXT.txt` and the supplied source. The handoff reports last
independently verified host commit `96db5e6f12b776ee2f6990ae06bd755fe90339bd`;
this preparation has no repository/HEAD, VM or control-record attestation.
All **17 original ZIP files are byte-for-byte unchanged**; all **15 manifest
SHA-256 entries match**. Every new file is under `experimental/two-process-session/`.
The pending peer-window VM milestone is not changed.

New code: `protocol.js`, `worker.js`, `coordinator.js`, `native-admission.js`,
`child-entry.cjs` and `integration/windows-native.cjs`. Supporting files: focused
`test/` suites/helpers/runner, `README.md`, `ADMISSION_PROPOSAL.md`, this handoff
and `TEST_RESULTS.txt`. No new packages or production integration.

## Assumptions and decisions

- Trusted coordinator plus two direct Node children; each child provisions exactly
  one independent volatile endpoint. Only public bundles/pins, bounded fixture
  text, committed ciphertext and fixed metadata cross inherited IPC. Private
  identity/prekey/session records remain child-only. Public prekey components in
  the public bundle are necessarily shared. Pins identify fixture peers, not people.
- One pending exchange, no retry/restart, at most 20 attempts including invalid
  and busy calls. One directional delivery is one exchange. Failure/ambiguity
  closes admission. Existing endpoint and artifact-store behavior stays intact.
- Existing admission is retained in parent and children, including the full
  environment prohibition. `ADMISSION_PROPOSAL.md` separately specifies the new
  topology/role checks. No IPC-related argv or environment exception is added.
- Normal shutdown requires endpoint closure, acknowledgment and observed direct
  child code-0 exit. Fault cleanup makes one termination request per owned direct
  handle and reports any unconfirmed exits. No descendant-control or memory
  zeroization claim. Fixed timeout/ownership details are in `README.md`.

## Actual validation

On **Linux x86_64, Node v24.22.1**:

```text
node experimental/two-process-session/test/pure.cjs
33 tests: 33 passed; 0 failed, cancelled, skipped or todo. Exit 0.
```

Protocol, endpoint/process doubles, simulated deadlines, admission snapshots and
the composed coordinator/worker seam only. Full output: `TEST_RESULTS.txt`.
Both native entry files also passed syntax-only `node --check`.

## Unexecuted work and exact next step

**Not run:** OS client children, Windows-native fixture, actual inherited IPC,
libsignal encryption, VM/build/UI integration or any existing suite. The ZIP lacks
`node_modules`, the pinned Windows runtime/native binary, A1 `app/policy.js` and
`app/profile.js` (and transitive dependencies), and lab approval/evidence inputs.
None were installed, substituted or fabricated.

After OM approves this boundary proposal, Builder integrates into the complete
admitted checkout, records the reviewed revision, and reproduces the pure command
above. The sole future native command, from `C:\FinneyA1Lab\source`, is:

```powershell
& 'C:\Program Files\nodejs\node.exe' experimental/two-process-session/integration/windows-native.cjs
```

Use existing offline lab authorization and unchanged guards, with no added
arguments, flags or environment overrides. Record actual A-to-B PreKey/B-to-A
Whisper, two distinct owned PIDs and observed shutdown outcomes. If the pinned
runtime leaves an IPC `NODE_` variable visible, admission fails; report the exact
guard incompatibility to OM without removing it. No native outcome is claimed here.
