# Proposed process admission — Operations Manager decision

Source preparation only. This file proposes admission of a new **offline fixture
topology**; it does not authorize execution or alter the pending peer-window VM
milestone. The existing reviewed files remain unchanged.

## Exact proposed additions

Run one trusted coordinator at the fixed
`experimental/two-process-session/integration/windows-native.cjs` entrypoint and
exactly two directly owned Node children at the fixed `child-entry.cjs` entrypoint.
Each child creates one fresh volatile endpoint. The coordinator assigns the public
fixture role through the first bounded inherited-IPC request, not an additional
command-line argument or environment variable. No shells, detached launch,
network listeners, process discovery, PID attachment or descendant ownership is
part of this proposal.

`native-admission.js` repeats the existing native fixture admission before any
native/client load in **all three processes**: Node v24.19.0, the fixed executable
path and SHA-256, no Electron runtime, exactly two argv entries, no execArgv,
the entire `FINNEY_`/`ELECTRON_`/`NODE_` environment prohibition, unchanged
`requireGuest('offline')`, fixed canonical source/package resolution, all existing
libsignal 0.102.1/protobuf 3.19.1 pins, and the existing two raw `relay_pb.js`
hash allowlist entries. It adds a canonical, regular, single-link entry-file check.
The new entrypoint bytes have no historical runtime attestation; their reviewed
revision belongs in the integration evidence.

The coordinator must have no inherited IPC properties. Each child must have an
already connected Node channel plus `send` and `disconnect`. These checks constrain
roles; they are not authentication of a real person or a hostile-process sandbox.
The coordinator uses only its directly returned child handles for ownership and
termination observation. Fixture identity pinning is scoped to this bootstrap.

## No existing guard removed or relaxed

The proposed code needs **no argv or environment exception**. Fork is to receive
an empty argument list and explicit empty `execArgv`. The parent rejects forbidden
environment names instead of deleting/filtering them to obtain admission.

Node internally supplies `NODE_CHANNEL_FD` and
`NODE_CHANNEL_SERIALIZATION_MODE` when establishing inherited IPC. Static
inspection of this preparation host's Node v24.22.1 bootstrap shows those names
removed before user code. That is **not evidence about the pinned Windows
v24.19.0 execution**. If either name remains visible there, the unmodified blanket
environment guard rejects the child. Do not add an allowlist or scrub the values
silently; return that exact compatibility issue to the Operations Manager for a
separate proposal based on the pinned runtime's observed behavior.

## Required existing inputs absent from the selected source ZIP

- `experimental/a1/app/policy.js` and `experimental/a1/app/profile.js`, including
  their transitive dependencies, which the unchanged guest guard requires.
- The pinned Windows Node executable and installed libsignal/protobuf packages,
  including the Windows native binary; no `node_modules` was supplied.
- The admitted `C:\FinneyA1Lab\source` and `fixtures` layout, existing offline
  execution-approval record, evidence directory and relevant control records.
- A complete checkout/revision attestation and the pending VM integration evidence.

No missing guard, dependency, approval record or runtime is fabricated here.
No Windows/native/two-process integration execution was performed in preparation.
Pure `checkInvocation` tests can exercise the role and flag/environment predicate
without invoking filesystem admission, guest inspection, fork, or native loading.
