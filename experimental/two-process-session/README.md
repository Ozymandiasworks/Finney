# Offline two-process session — source proposal

This experiment places the existing volatile Signal endpoints in **two separate
direct Node child processes**. A third, trusted coordinator owns their inherited
IPC channels. It is prepared for the Operations Manager's process-boundary decision
before Builder integrates or runs it. Nothing imports it from production Finney.

The supplied reviewed crypto, session, preparation adapter, artifact store, guest
guard and package files remain unchanged. There are no new dependencies. The only
native fixture is `integration/windows-native.cjs`, explicitly **UNEXECUTED** in
this preparation. The existing pending peer-window VM milestone is unaffected.

## Components and boundary

| File | Responsibility |
| --- | --- |
| `coordinator.js` | Own two child handles; bootstrap public pins; serialize exchanges; verify recipient text; observe and report direct-child exits. |
| `worker.js` | One endpoint factory call and one private endpoint; strict sequential commands; endpoint-operation and IPC watchdogs. |
| `protocol.js` | Bound canonical JSON strings, exact public schemas and canonical base64; no private-state operation or generic command dispatch. |
| `native-admission.js` | Preserve existing runtime/guest/package checks; add fixed entry paths and IPC role checks. |
| `child-entry.cjs` | After admission, load native code, create one endpoint and a fresh ciphertext artifact root, then implement process exit policy. |
| `integration/windows-native.cjs` | The single proposed offline Windows-native roundtrip fixture. |
| `test/pure.cjs` | Run only this increment's pure tests directly in one Node process. |
| `ADMISSION_PROPOSAL.md` | Exact additive topology proposal and unchanged admission safeguards. |

Each child's one `createEphemeralClient` call owns its memory backend, identity
private key, private prekeys, ratchet/session records and prepared/accepted records.
Those objects are never IPC payloads. Public bundles necessarily include public
identity and public prekey components; they contain no private prekey records.
The coordinator never creates an endpoint or loads the native module.

Both children are trusted local fixture participants. They share the lab account;
separate processes are not a hostile-code security sandbox, OS credential boundary
or protection against a privileged process reading memory. The trusted coordinator
sees fixture plaintext, public bundles and ciphertext. This is an offline process
boundary experiment, not private communication from the coordinator.

No TCP, HTTP, sockets exposed by this code, external services, wallet/stamp work,
persistent messaging identities or legacy relay mappings are introduced. The
artifact store's `xec-regtest` value is existing artifact context, not network
activation. Native types are exactly PreKey=3 and Whisper=2, never relay enum values.

## Bootstrap and exact delivery

1. The parent passes unchanged admission, then forks the fixed child entry twice,
   using the selected Node executable, empty arguments and `execArgv`, JSON IPC,
   ignored standard streams and no detached launch. It retains only those direct
   handles. Each child independently repeats admission before native/client load.
2. The coordinator sends `open` over each owned channel. A child binds its run ID
   and endpoint label once and constructs its own fresh device-1 address. Each
   `open` response contains its canonical public bundle and process ID. The parent
   matches that PID to its own child handle and rejects shared identities/PIDs.
3. After both responses, the coordinator independently captures each channel's
   public identity bytes and sends the other endpoint's bundle and captured pin.
   The child calls unchanged `bindPeer`; pin equality precedes native signature
   validation. No rebind, TOFU, discovery or runtime contact lookup is permitted.
   **Fixture pinning is trust in this local bootstrap, not authentication of a
   real person.** Run IDs correlate one fixture; they are not credentials.
4. `exchange(from, text)` sends one `prepare` request. The sender awaits unchanged
   `prepareText`, then reads only that returned committed ID using `readPrepared`.
   It checks the exact type/length and copies those reopened bytes to canonical
   base64. A failed read never causes fresh encryption or a resend.
5. The coordinator forwards the **identical base64 string and native type** to
   the recipient. Decoding is canonical and byte preserving. The recipient's
   unchanged `receive` persists/reopens ciphertext and commits accepted state
   before returning text. The coordinator requires exact primitive-string equality
   with the submitted text before releasing only:

   ```js
   { ok: true, from, to, artifactId, nativeType, ciphertextBytes, verified: true }
   ```

The artifact ID stays the sender's context-bound store ID. It is not recomputed as
a plain SHA-256, and the recipient can have a different context-bound artifact ID.
Success establishes the observed fixture text comparison at that time; it is not
durable recovery, human authentication, production delivery or future liveness.

## Protocol, limits and ordering

All application IPC messages are one bounded JSON **string**, with exact keys,
version 1, a 32-character lowercase hexadecimal run ID, one of the two endpoint
labels, and a monotonically increasing per-child request number. Responses must
match the pending channel, run, endpoint, number and operation. There are no
unsolicited ready messages or exit messages, no queue, and no sendHandle transfers.

| Boundary | Limit / behavior |
| --- | --- |
| Fixture text | Nonempty, well-formed Unicode; at most 1,024 UTF-16 units and 1,024 UTF-8 bytes. BOM preserved by the existing payload helper. |
| Ciphertext | 1–1,048,576 bytes; canonical base64 only. |
| Public bundle | At most 4,096 UTF-8 bytes; exact existing serializer roundtrip. Unknown/private fields or noncanonical input are rejected. |
| Wire string | At most 1,414,488 UTF-8 bytes and string units, checked before JSON parsing. |
| Exchanges | At most 20 local attempts, including invalid-input and BUSY refusals, preserving the preparation adapter's budget. |
| Pending work | One exchange globally; one request per child; no automatic retry or restart. |
| Child requests | At most 23: open + pin + at most 20 combined prepare/receive operations + shutdown. |
| Parent request deadline | 10 seconds including send callback and matching response. |
| Child endpoint command | 10 seconds for the whole command; prepare includes preparation and reopening. |
| Child response callback | 10 seconds after encoding/sending a result. |
| Child inactivity | 30 seconds waiting for a command, including initial open. |
| Lifetime | 120 seconds from coordinator start / worker creation. |
| Graceful exit observation | 3 seconds after shutdown requests complete. |
| Forced exit observation | 3 seconds after one direct-child termination request. |

An exchange is one directional delivery. A-to-B plus B-to-A consumes **two**
exchanges, so at most ten such roundtrips fit. Each direction consumes one operation
in each endpoint, preserving the unchanged core's 20-operation cap. The worker
never requests an extra prepared read beyond its one read per successful prepare.

Malformed messages, duplicate keys, extra fields, unsupported types, handles,
wrong channels/endpoints/runs/PIDs, duplicate responses, unexpected operations and
out-of-order numbers close admission. The worker also rejects overlapping requests.
A response alone is insufficient: the parent waits for its send callback too.
`send()` returning false, throwing, timing out or calling back with an error is
treated as ambiguous delivery and terminal; false is never interpreted as proof
that the other side did not receive the message. No response is retried.

Application bounds apply **after Node has decoded its IPC frame**. They do not cap
Node's internal allocation for a hostile frame or preempt a blocked native/JS
event loop. The local peers/runtime are trusted. The independent parent can time
out a blocked child; an external lab supervisor is still needed for parent/process
tree containment. The fixture does not claim a hostile-input transport sandbox.

## Ownership, close and failure

The coordinator owns every direct handle as soon as `spawnChild` returns it,
including the first child if the second launch fails. It never attaches by PID,
discovers processes, restarts a child, launches a shell, detaches or unrefs a child.
The native child entry's admission calls `requireGuest`, whose profile inspector
launches fixed PowerShell descendants. Those inspection descendants are outside
the coordinator's two direct Node handles. No claim is made about unseen
descendants, native-library behavior or process-tree containment.

`close()` synchronously closes admission and returns an idempotent cleanup promise:

- Before start: no children are launched; cleanup is empty.
- During startup: `START_CANCELLED` uses the fault path for the known direct
  handles. It does not send shutdown to an unassigned worker or provision an
  endpoint merely to close it.
- From ready, including a pending exchange: the current request drains within its
  existing deadline; no later delivery stage or success metadata is allowed.
  Already committed receiver/sender state is not rolled back. Once idle, each
  child gets one shutdown command. The worker calls endpoint `close()` only after
  its operation has settled and acknowledges only after `close()` returns.
  Following a successful response-send callback, the child disconnects IPC and
  sets exit code 0, allowing natural exit.
- A parent-observed Node ChildProcess **`exit` event**, with code 0 and no signal,
  is required for graceful cleanup success. A shutdown acknowledgment, IPC
  disconnect, `close` event, `kill()` return value or `child.killed` flag is not
  substituted for that observation.

Unexpected child exit, IPC failure, invalid response, timeout, mismatched text or
any endpoint error seals the entire pair. Pending requests resolve to the public
`CLOSED` refusal. The coordinator requests `SIGTERM` once on each still-unobserved
direct child handle, disconnects that channel if connected, then waits for an exit
event for at most three seconds. It performs no PID/tree lookup or automatic
escalation. Any unobserved direct child remains explicitly unconfirmed.

The cleanup report separates `shutdownAcknowledged`, `exitObserved`, exit code /
signal, and `terminationRequested` / `terminationAccepted`, with an
`unobservedDirectChildren` count and `descendantControl: 'not-established'`.
It is a snapshot at the observation deadline. Direct handles/listeners remain
owned afterward; no unknown process is declared dead or detached to make the
fixture appear complete. Consequently an unresolved handle may keep the harness
alive after its bounded cleanup report; the lab supervisor must resolve it.

On child failure, the worker seals admission and suppresses late results. It
defers endpoint `close()` until a pending operation settles if that happens while
the process still exists. The native child entry exits with code 1 on failure,
even if native work never settles; this is not a promise of graceful native
cleanup or deterministic key/memory zeroization. Ciphertext artifacts are
preserved in fresh `fixtures/finney-two-process-<run>-<endpoint>-*` roots.
No durable private state or restart/recovery path is created.

## Focused preparation and future integration

From the source root, the exact pure command is:

```text
node experimental/two-process-session/test/pure.cjs
```

It uses channel/process/endpoint doubles and simulated clocks; it does not fork,
load native crypto, create artifacts, exercise guest filesystem admission, or run
the existing suites. See `HANDOFF.md` and `TEST_RESULTS.txt` for actual results.

After the OM decision, Builder restores the complete admitted checkout and the
already pinned dependencies, reviews the changed boundary, and transfers the
new files without changing reviewed source. Only then may the one native fixture
be considered in the existing authorized offline Windows x64 lab:

```powershell
Set-Location 'C:\FinneyA1Lab\source'
& 'C:\Program Files\nodejs\node.exe' experimental/two-process-session/integration/windows-native.cjs
```

No extra arguments, flags or environment overrides. The expected future result
is an A-to-B PreKey followed by B-to-A Whisper, with two distinct direct child PIDs,
exact recipient matches and two observed code-0 exits. This is a **test plan**,
not an observed result. Admission incompatibility must be reported with the exact
failed guard; do not remove it or fabricate missing dependencies/control records.
