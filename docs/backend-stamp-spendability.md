# Backend stamp spendability fixture

**Status: PROPOSAL_ONLY.** Prepared for Operations Manager (OM) against input
baseline `17d1bac7362e58355b0b41c35649b19a07612314`. This is a proposed future
controller-invoked diagnostic. Backend, bitcore, Level, Signal, constructors,
transactions and Windows execution are **UNEXECUTED in Chat**. The exact local
syntax-check record belongs to `RETURN_TO_OM.md` and `OUTPUT_MANIFEST.json`.

The sole proposed implementation is
`scripts/test-backend-stamp-spendability.cjs`. It exercises the real bundled
`PayloadConstructor` stamp HD methods and the actual artifact-relative
`bitcore-lib-xec` transaction/signature APIs. It adds a serialized synthetic
funding/output/spend chain; it does not rerun the six earlier compatibility
groups or implement a production spending feature.

## Controller boundary and invocation

The existing controller must admit the executable, fixture, bundle, genuine
external dependency tree and environment, protect their paths and the unopened
store locations, enforce a **30-second owned-process limit**, and allow a
**5-second capture drain**. This proposal supplies no controller, process
wrapper, hard-timeout substitute, installer or cleanup operation.

The child accepts exactly these four arguments, in this order:

```text
--bundle <ABSOLUTE_ADMITTED_FINNEY_BACKEND_CJS> --sha256 <PREVIOUSLY_RECORDED_64_HEX_SHA256>
```

A future Windows PowerShell command, submitted through that existing controller,
is shown below. Every angle-bracket value is an explicit placeholder, not a
current path or grant of execution authority. The bundle basename must be
`finney-backend.cjs`.

```powershell
& '<ABSOLUTE_ADMITTED_NODE_EXE>' '<ABSOLUTE_REVIEWED_FIXTURE_CJS>' --bundle '<ABSOLUTE_ADMITTED_FINNEY_BACKEND_CJS>' --sha256 '<PREVIOUSLY_RECORDED_64_HEX_SHA256>'
```

The fixture checks argument count/order, absolute non-NUL bundle path and
basename, the digest format, a nonempty regular leaf file via `lstatSync`, and
the SHA-256 of its bytes before loading. An invalid or unreadable artifact fails
before any backend constructor is called. A leaf symlink fails the regular-file
test. The fixture then performs ordinary `require(artifact)` once and resolves
bitcore with exactly `createRequire(artifact)('bitcore-lib-xec')`; it checks the
supplied package version, `v8.25.31`.

**These sequential checks are not atomic authentication or protection against
path races.** The hash does not authenticate its own provenance or cover external
dependencies. It does not pin the bytes later reopened by `require`, check all
parent path components, or establish ownership of any location. The controller
owns those admission and protection decisions. Ordinary module resolution,
caches and the real duplicate-instance guard remain intact; there is no second
source-local/reference import, loader, alias, `NODE_PATH` configuration, method
patch or copied crypto implementation.

## Real unopened, keyless construction

The actual constructor chain is:

1. `backend.walletStorage.LevelUtxoStore(walletPath)` and
   `backend.messageStorage.LevelMessageStore(messagePath)`.
2. `backend.wallet.Wallet(walletStore, { networkName: 'testnet',
   numAddresses: 0, numChangeAddresses: 0 })`.
3. `backend.relay.RelayClient('https://finney.invalid', wallet, {
   networkName: 'testnet', messageStore, getPubKey: () => null })`.
4. Read the real `relay.payloadConstructor`.

The reserved locations, relative to the directory containing the fixture, are
`../unopened-stamp-spendability-wallet-fixture` and
`../unopened-stamp-spendability-message-fixture`. The controller must allocate
these names to this task under protected parents. The child never creates or
reserves them on disk. `lstatSync` must report `ENOENT` before construction;
existing files, directories and dangling symlinks are refused, and other I/O
errors are failures. Both paths are checked immediately after construction and
again in `finally`, including after a case or constructor failure. A detected
path is not removed.

The fixture never calls store `Open`/`Close`, wallet key setters, `init`, listeners,
Chronik, relay service, payment, profile or network methods. It does not inspect
private store state or replace storage providers. Public checks require unset
wallet extended/identity keys, unset Chronik clients and polling timer, empty
wallet/change key collections, and an unset relay token at setup. Wallet
keylessness is checked again in `finally`. The inert URL is an argument, not an
isolation mechanism; import/environment control still belongs to the controller.

## Three substantive cases

| Case | Required evidence in the future child |
| --- | --- |
| `synthetic-stamp-funding-roundtrip` | Disposable donor and recipient, public stamp HD root and non-hardened child 0/child 0, exact funding/change accounting, original donor signing and input-signature validity, normal checked serialization, unmodified parse byte/ID equality, unique parsed stamp output and expected donor change. |
| `recipient-signs-parsed-stamp-output` | In-memory recipient WIF restoration, matching private stamp HD child, identical public key/address/output script, a new spend built from the parsed funding ID and actual output index/script/value, one candidate signature, fully signed state, valid input signature, and normal checked serialization. |
| `wrong-bindings-do-not-sign` | Two named binding checks: scalar 2 with the restored correct recipient, then scalar 1 with an independently generated wrong recipient. Each gets a fresh unsigned spend and must return zero candidate signatures before/after signing, stay not fully signed, and retain an empty input script. |

Donor, recipient and wrong-recipient identities each come from one explicit
`PrivateKey.fromRandom('testnet')` call. The fixture adds no retries, regeneration
loop, fuzzing or extra case. Existing library internals remain unchanged.
Exceptional derivation failures fail the attempt.

The public 32-byte digests are `00...01` (31 zero bytes followed by `01`) and
`00...02`. They represent synthetic scalars 1 and 2, **not real message hashes**.
The original fake input transaction ID is taken verbatim from the supplied
`scripts/test-xec-signing.js`:
`00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff`.
No associated outpoint exists for this test.

All address construction passes `'testnet'` explicitly, and each constructed
address must render with `ectest:`. Existing intermediate defaults inside
`PayloadConstructor` are unchanged. Public and private roots use its actual
`constructStampHDPublicKey`/`constructStampHDPrivateKey` methods, followed by
`deriveChild(0, false).deriveChild(0, false)`.

### Exact accounting

All values below are integer satoshis; there is no XEC-unit conversion.

| Transaction | Synthetic input | Stamp output | Ordinary recipient output | Donor change | Actual fee |
| --- | ---: | ---: | ---: | ---: | ---: |
| Funding | 100000 | 90000 | — | 9000 | 1000 |
| New spend | 90000 | — | 89000 | — | 1000 |

Funding calls `.to(stampAddress, 90000).fee(1000).change(donorAddress)` before
signing. Assertions cover input/output counts, public amount getters, actual
input-minus-output remainder, declared fee, and the actual donor change script
and value. The parsed funding must contain exactly two outputs and exactly one
matching stamp script at value 90000; the other output must be donor change at
9000. Each new spend uses that parsed output's real index, script and value.

The earlier basic signing fixture did not include its unspent change in the
outputs and did not call checked serialization. Its successful signing record
therefore cannot be reused as checked-serialization evidence for this scenario.

### Checked serialization and the parsed-input limitation

The two acceptance gates are no-argument `funding.serialize()` on the original
signed funding transaction and no-argument `spend.serialize()` on the newly
constructed, correctly signed stamp spend. Neither has unsafe or disabling
options. If either fails, the fixture fails; it has no fallback encoder or retry.

After funding passes its checked gate, `new bitcore.Transaction(fundingHex)`
parses it. `parsedFunding.toBuffer()` must exactly equal
`Buffer.from(fundingHex, 'hex')`, and `parsedFunding.id` must equal `funding.id`.
This compares the wire encoding of **already checked bytes**. It does not claim
that the parsed object passes a second checked serialization. The parsed funding
object is not mutated, and its inputs receive no signature-method calls.

The supplied parser returns generic `Input` objects without previous-output
metadata. A direct checked `parsedFunding.serialize()` would first encounter
`Transaction.Input.MissingPreviousOutput`. Attaching a fabricated `output` field
does not fix the remaining generic-input limitation: checked serialization would
then reach `Transaction.isFullySigned()` and fail with
`Transaction.UnableToVerifySignature`. The earlier proposal's metadata assignment
and invalid-output-sum explanation were therefore incorrect.

If OM requires a second normal checked serialization of the unmodified parsed
funding object, that interpretation conflicts with this supplied implementation.
This proposal reports that conflict; it does not attach metadata, replace parsed
input classes, patch methods, disable checks or count a failed checked call as a
pass. The requested chain is expressed using the original checked funding bytes,
their lossless wire roundtrip, and a new metadata-complete spend.

`getSignatures(key)` generates candidate signatures for matching inputs; it is
not an extractor of signatures already installed in a transaction. The fixture
uses the supplied compatibility pattern: sign, require one candidate signature
and fully signed state, and verify with
`transaction.inputs[0].isValidSignature(transaction, signatures[0])`.
It does not use transaction-level `isValidSignature`, whose input-type guard is
unsuitable for this inherited P2PKH verifier in the supplied fork.

## Result contract and failures

The fixture emits one concise JSON line of its own, containing its fixed fixture
name, expected and computed bundle digests, `syntheticOnly`, the three case
outcomes, two nested binding outcomes, final postcondition outcomes, attempted
and completed case counts, and `failedPhase`. Digests are `null` until available;
on a hash mismatch the computed digest is retained.

Every case/binding starts `NOT_ATTEMPTED`, becomes `ATTEMPTED` while its body is
running, and ends `PASS` or `FAIL`. Later work stays `NOT_ATTEMPTED` after failure.
`attemptedCases` counts substantive cases entered; `completedCases` counts their
bodies completed successfully. Postconditions are separate infrastructure
checks, not additional substantive cases. Thus three completed case bodies can
coexist with overall `FAIL` if a final postcondition fails. The first failed
phase is preserved; each postcondition also records its own result.

Failures set `process.exitCode = 1` and use a fixed error category. Exception
text, stacks, assertion objects, keys, WIFs, private bytes and full transactions
are never included. There is no `process.exit`, timeout, child process, file
write/deletion, dependency installation or network request in the fixture.
WIF restoration is expression-local; private material is not attached to Wallet,
stores, the result object or an external service.

Future controller acceptance requires all three named cases and both bindings
to pass, every final postcondition to pass, the expected digest, normal process
exit 0, and complete captured output within the controller's bounds. A JSON
`PASS` alone is not evidence of normal termination, isolation or admission.
Thrown-operation diagnostics are intentionally redacted; the precise phase and
retained source identify where OM/Builder must investigate.

## Source evidence

Locations below refer to the supplied packet, whose manifest hashes were checked
as data. They are not a live checkout or runtime attestation. Reference files are
reading inputs only and are not imports for this fixture.

| Decision | Supplied source location |
| --- | --- |
| Actual module loading/constructor pattern | `scripts/test-backend-crypto-compat.cjs`, setup; `tooling/backend-build/entry.cjs`; `artifact-as-data/finney-backend.cjs:9953–9956` (ordinary bitcore external). |
| Unopened stores | `src/cashweb/wallet/storage/level-storage.ts:37–42,51–64`; `src/cashweb/relay/storage/level-storage.ts:26–40`. |
| Keyless Wallet and inert RelayClient | `src/cashweb/wallet/index.ts:49–77,90–103,131–136`; `src/cashweb/relay/index.ts:83–88,184–214`. |
| Actual stamp HD APIs and existing defaults | `src/cashweb/relay/crypto.ts:112–173`. |
| Public non-hardened derivation | `reference/bitcore-lib-xec/lib/hdpublickey.js:142–180`; `reference/bitcore-lib-xec/lib/hdprivatekey.js:188–195,224–273`. |
| Explicit address network | `reference/bitcore-lib-xec/lib/privatekey.js:373–375`; `reference/bitcore-lib-xec/lib/publickey.js:368–370`; `reference/bitcore-lib-xec/lib/networks.js:187–195`. |
| Checked serialization and exact fee | `reference/bitcore-lib-xec/lib/transaction/transaction.js:257–283,303–379,776–780,825–841,955–986`. |
| Wire parser and generic inputs | `reference/bitcore-lib-xec/lib/transaction/transaction.js:386–425`; `reference/bitcore-lib-xec/lib/transaction/input/input.js:100–122`. |
| Public ID in this fork | `reference/bitcore-lib-xec/lib/transaction/transaction.js:105–155`. |
| Correct signing and wrong-key refusal | `reference/bitcore-lib-xec/lib/transaction/transaction.js:1188–1249`; `reference/bitcore-lib-xec/lib/transaction/input/publickeyhash.js:35–50,64–90`; `reference/bitcore-lib-xec/lib/transaction/input/input.js:186–198`. |

The source fee/dust checks reveal no conflict with the requested amounts, but
that observation is not a runtime result. All backend and transaction outcomes
remain **UNEXECUTED** until separately reviewed and run by the owner.

## Meaning and limits

Fabricated funding and self-verification by the existing implementation provide
API self-consistency evidence only. They do not establish consensus acceptance,
live XEC stamp redemption or recognition, message authentication, recipient
identity, modern messaging, privacy, wallet custody/recovery, VM/GUI behavior or
whole-alpha acceptance. Restoring a disposable in-memory WIF does not test a real
wallet recovery process. This is not an independent crypto/security review.

The fixture never calls `Relay.redeemStampForProof`, bypasses its authorization or
network requirements, broadcasts, or uses actual user keys, profiles or funds.
OM reviews this proposal before any Builder integration or Windows run.
