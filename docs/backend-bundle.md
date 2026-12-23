# Backend CommonJS library

The backend library build configuration and fixtures are implemented at source commit
0b9639e8da3f5f40ef44e6953fe2bb16d9f4ac9c. A Windows host build and the three-case
runtime smoke passed on November 18, 2026 (CST). This is a backend component record;
GUI, VM and whole-alpha acceptance remain separate.

## Public contract

The output is dist-backend-bundle/finney-backend.cjs, a CommonJS library with five
module namespaces:

| Property | Original emitted module | Public constructors |
| --- | --- | --- |
| wallet | src/cashweb/wallet/index.js | Wallet |
| relay | src/cashweb/relay/index.js | ReadOnlyRelayClient, RelayClient, default |
| messageStorage | src/cashweb/relay/storage/level-storage.js | LevelMessageStore |
| walletStorage | src/cashweb/wallet/storage/level-storage.js | LevelUtxoStore |
| protocol | src/cashweb/relay/relay_pb.js | Existing generated protocol constructors |

The entry exposes existing modules without copying implementation bodies or
constructing application objects. relay.default is RelayClient. Wallet has no
default export. The protocol namespace retains Header, ProfileEntry, Profile,
PayloadEntry, Payload, StampOutpoints, Stamp, Message, MessageSet, PushError,
PushErrors, MessagePage and PayloadPage, including existing nested enums.

The database-opening adapter src/adapters/level-message-store.js is excluded.
The two storage class modules are the intended entry points.

## TypeScript callers in this checkout

tooling/backend-build/backend-api.d.ts supplies BackendApi, whose five property
types reference the actual source module namespaces. It adds no runtime loader or
validation. Match the loaded, verified artifact to this source revision.

~~~typescript
import type { BackendApi } from './tooling/backend-build/backend-api'

// The existing admitted loader supplies recordedArtifactPath and verifies it.
const backend = require(recordedArtifactPath) as BackendApi
~~~

These are source-linked types for this checkout, not a standalone portable
declaration package. They require the same backend sources and genuine declarations
as the maintained strict build. No runtime package, GUI/shared configuration or
crypto implementation is changed by this interface.

tsconfig.backend-api.json extends tsconfig.backend.json, retains its explicit
backend roots and strict declaration checks, includes the compile-only consumer
under test/types, and sets noEmit. Using the qualified isolated compiler snapshot:

~~~text
node node_modules/typescript/lib/tsc.js -p tsconfig.backend-api.json --pretty false --listFiles
~~~

The Windows TypeScript 5.7.3 consumer check passed once with Node 24.19.0 and the
genuine Node 24.10.1 declarations: 211 resolved files, empty stderr, no emission.
It checks constructor/protocol use, exact namespace keys, non-any public constructors
and expected rejection of invalid members/argument types. Consumer functions are
never invoked; this is type compatibility evidence, not another runtime result.

## Build inputs and resolution

Use a fresh isolated build project with the committed tooling/backend-build files,
the qualified saved JavaScript emission at dist-backend, and the exact admitted
webpack 5.76.0 tool files. The TypeScript compilation procedure and its separate
compiler/declaration requirements are documented in [backend-build.md](backend-build.md).
Bundling reuses that emission; it does not run TypeScript or the GUI toolchain.

The configuration targets Node/CommonJS. It bundles relative/internal imports and
maps src/* to dist-backend/src. Bare packages, scoped packages, package subpaths and
Node built-ins remain normal CommonJS externals. The completed build contained 24
reachable emitted backend modules, one entry and thirteen external requests:

- Runtime packages: atob, axios, bitcore-lib-xec, bluebird, btoa, google-protobuf,
  isomorphic-ws, level, node-forge and vcf.
- Node built-ins: assert, events and path.

src/utils/constants is internal to the library. The graph contains no adapter,
renderer, Vue, Quasar or Electron entry. A successful bundle build alone does not
establish that its external packages can load.

Keep the tool and runtime staging sets separate. Copy selected, identity-recorded
package files with their actual nesting; do not merge an old installed tree.
The runtime fixture used the genuine current local bitcore 8.25.31 source,
bn.js 4.12.3, node-forge 1.4.0, root ws 8.21.3 and the retained Level/native files.
Consumer-specific inherits 2.0.1 copies coexist with root inherits 2.0.4.
The recorded complete data plan has 97 package locations, 96 versions and 141
required dependency edges. Type-elided Chronik data in that plan is not an
additional import of this library.

No package installation, lifecycle script, dependency upgrade, fake module,
NODE_PATH, require hook or source-import rewrite is part of this build.

## One-shot build and retained output

The maintained command is scripts/build-backend-bundle.cjs. From the admitted
fresh project, using the verified Node executable above:

~~~text
node scripts/build-backend-bundle.cjs
~~~

It accepts no arguments and requires the admitted webpack 5.76.0 snapshot.
It uses this unchanged configuration, runs the compiler once and awaits compiler
closure. Run and close failures are both retained in its JSON failure result.
A successful result reports the regular artifact's byte count and SHA-256,
warnings and compiler closure. The invoking controller still owns environment
admission, the process deadline and capture; this is a build command, not a
process-control wrapper or an installer.

The command's first Windows invocation exited naturally 0 in about 0.996 seconds,
with no warnings, complete capture and empty stderr. Its 389852-byte output
matched the already runtime-qualified bundle byte for byte at SHA-256
da50f320fc3ef69e2c1fe73ab1c7a327776048a39f6f5103672b39c9892796ad.
This exercises the new command in a second fresh isolated project; it does not
rerun or expand the earlier runtime acceptance. Error and refusal branches of
this new command were reviewed as source, not separately executed.

Requiring the plain configuration loads only Node built-ins. Its beforeRun hook
exclusively creates dist-backend-bundle; existing output causes failure. Cleaning,
watch mode, persistent webpack cache, minification and split/runtime chunks are
disabled. Preserve failed output and select a fresh project for a distinct attempt.

The reference controller verified Windows Node 24.19.0 at
F:\Finney\RUNTIMES\Node\24.19.0\node.exe, SHA-256
3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237.
A version label alone is insufficient. It used the local webpack Node API rather
than webpack-cli or an install-on-demand command.

From the isolated build project, the build API is:

~~~javascript
const webpack = require('webpack');
if (webpack.version !== '5.76.0') throw new Error('Unexpected webpack');
const compiler = webpack(require('./tooling/backend-build/webpack.config.cjs'));
compiler.run((error, stats) => {
  if (error) console.error(error);
  if (stats) console.log(stats.toString({
    colors: false, all: false, errors: true, warnings: true,
    assets: true, modules: true, nestedModules: true,
  }));
  if (error || !stats || stats.hasErrors() || stats.hasWarnings()) {
    process.exitCode = 1;
  }
  compiler.close(closeError => {
    if (closeError) {
      console.error(closeError);
      process.exitCode = 1;
    }
  });
});
~~~

The existing controller must enforce fresh staging, exact inputs, environment
admission, a 90-second owned build-process limit and five-second output drain.
Use a fresh task-owned F: TMP/TEMP and child-only NODE_DISABLE_COMPILE_CACHE=1.
Reject the unexpected Node/native injection settings listed in backend-build.md;
do not silently clear them. Preserve the raw command, environment, stdout/stderr,
PID, exit, compiler close, actual module graph, output inventory and hashes.
The API example itself does not enforce these controls or observe descendants.

The reference build produced exactly one file: finney-backend.cjs, 389852 bytes,
SHA-256 da50f320fc3ef69e2c1fe73ab1c7a327776048a39f6f5103672b39c9892796ad.
Its process exited naturally 0 in about one second, with no webpack errors or
warnings. All 2543 staged build inputs remained unchanged.

devtool is false: no bundle source map is emitted. Earlier maps remain separate
input evidence and are not chained to original TypeScript by this configuration.
Deterministic IDs and a fixed filename are not a repeat-build reproducibility proof.

## Real runtime smoke

The unmodified scripts/test-backend-bundle-smoke.cjs takes exactly these ordered
arguments:

~~~text
node scripts/test-backend-bundle-smoke.cjs --bundle <absolute recorded artifact> --sha256 <recorded 64-hex digest>
~~~

Use the recorded build digest for the staged artifact; do not refresh the expected
digest from a replacement at launch. Sequential regular-file/hash checks are not
atomic authentication or path-race protection, and the bundle digest does not
cover external packages. The controller must preserve genuine dependency identities
and a protected staging location.

The fixture has exactly three cases:

| Case | Work |
| --- | --- |
| namespace-exports | Load the real library and inspect the five namespaces, existing public constructors and protocol methods. |
| payload-ascii | PayloadEntry kind text and body Finney, exact wire hex 0a04746578741a0646696e6e6579. |
| payload-utf8-zero | Kind text/π and body A<NUL>café 雪, exact wire hex 0a07746578742fcf801a0b4100636166c3a920e99baa. |

The generated schema encodes kind as field 1 and body as field 3. Both vectors
check exact serialized bytes, decoded kind/body, empty headers and reserialization.
Only protocol entries are constructed. The fixture does not initialize Wallet,
RelayClient or stores, open databases/profiles, create keys, sign, broadcast,
start connections or create child processes.

The reference Windows invocation passed all three cases and exited naturally 0 in
about 0.695 seconds, within its 15-second owned-process limit and five-second capture
drain. Output capture completed and stderr was empty. All 2524 staged runtime files
(including the library, fixture and source metadata) remained unchanged; no extra
project file or final temporary file was observed. No unchanged storage or
configuration suite was replayed for this smoke.

The controller must require the matching backend-bundle-smoke JSON with PASS,
all three named PASS cases, the captured bundle digest, normal exit 0 and complete
capture. A PASS line alone cannot establish termination or isolation.

## Import effects and native data

Import evaluates external code. Generated protobuf registers global symbols;
bitcore retains its duplicate-instance guard, global version marker, network
tables and curve/BN setup. Forge initializes APIs and a PRNG context. The entry
does not disable these behaviors.

Actual ws 8.21.3 metadata declares bufferutil and utf-8-validate optional. Neither
is installed in the recorded runtime. Its unchanged bufferutil try-require
fallback remains, and UTF-8 validation selects Node's buffer.isUtf8 when available.
No WS_NO override was set. These are package behaviors, not new guard exceptions.

level imports leveldown and its ordinary node-gyp-build binding loader. The retained
Windows x64 candidate is 506368 bytes, SHA-256
de3ebd6867629d847da8e004e21e5eea5a54f792eb3cf4e8d99a06757a2a138d.
Its presence and this import result do not replace separately qualified database
operation/recovery evidence.

## Focused offline crypto API compatibility

scripts/test-backend-crypto-compat.cjs accepts the same ordered --bundle and
--sha256 arguments as the import smoke. It uses the real library plus ordinary
artifact-relative CommonJS dependency resolution. It adapts the existing
test-xec-signing.js and test-core-crypto.js oracles to the actual bundle without
transpiling source methods, substituting modules or resetting the bitcore guard.

One Windows Node 24.19.0 invocation passed six groups: XEC P2PKH sign/verify,
shared-key agreement, seven bounded encryption lengths, stealth-key agreement,
stamp/HD reconstruction after an in-memory WIF round trip, and changed payload
commitments. The process exited naturally 0 in about 0.840 seconds, within a
30-second owned-process bound; capture completed and stderr was empty.

All keys are disposable synthetic testnet fixtures, held only in the child and
never attached to Wallet, logged or persisted. The signing input is fabricated.
Real Wallet/Relay/store constructors are used without setXPrivKey, init, Open,
network or broadcast calls. The two unopened database paths stayed absent and
all 2525 staged input bytes remained unchanged. Output effect fields describe
the fixture's explicit actions and local observations, not an independent
system-wide IO/network observer.

Both sides of these comparisons use the existing implementations. This is API
self-consistency/interop evidence, not an independent cryptographic or consensus
oracle, funded transaction test, modern Signal session, whole-message delivery,
VM qualification or security/alpha acceptance. Production algorithms are unchanged.
The existing admitted controller owns staging, environment and process limits.

## Evidence and limits

Local records are retained under:
F:\Finney\WORK\20261111_TWO_PROCESS_670970da\HANDOFFS\BUILDER\BACKEND_WEBPACK_LIBRARY_BUILD_20261118_V1
and
F:\Finney\WORK\20261111_TWO_PROCESS_670970da\HANDOFFS\OM\BACKEND_RUNTIME_COMPLETION_AND_SMOKE_20261118_V1.

The configuration test also passed 36 cases once on Windows before the source
commit. Earlier Chat Linux syntax/configuration results remain preparation
evidence. This Windows build used a selected existing local tool snapshot;
source-lock versions and file hashes matched, but original registry provenance
of that tool snapshot was not independently re-established.

The controller observed its retained process handles, capture and task files.
It did not independently observe all system/transient IO, network effects or
unseen descendants. These results qualify the host library's import/export
surface and two deterministic protocol round trips. Wallet startup, persistence
and recovery, crypto/key custody/signing, networking, GUI/VM operation and whole
Finney/private-alpha independent acceptance remain outside this result.
