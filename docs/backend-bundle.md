# Backend CommonJS bundle proposal

**Status: PROPOSAL_ONLY.** Baseline: `c06e8de39ef16ed4463951ccc1a1fcf12fb287a6`.

This adds a small bundling entry, a plain webpack 5 configuration, a pure configuration test and a future controller-invoked smoke fixture. The input is the existing `dist-backend/` emission. No TypeScript rerun, application launch or GUI build is part of this proposal. Task B can be reviewed independently of task A; runtime execution still needs an admitted dependency closure.

## Library contract

Proposed output: **`dist-backend-bundle/finney-backend.cjs`**. It is one CommonJS library, with exactly these five namespace properties on `module.exports`:

| Property | Actual module under `dist-backend/` | Existing public exports |
| --- | --- | --- |
| `wallet` | `src/cashweb/wallet/index.js` | `Wallet` |
| `relay` | `src/cashweb/relay/index.js` | `ReadOnlyRelayClient`, `RelayClient`, `default` |
| `messageStorage` | `src/cashweb/relay/storage/level-storage.js` | `LevelMessageStore` |
| `walletStorage` | `src/cashweb/wallet/storage/level-storage.js` | `LevelUtxoStore` |
| `protocol` | `src/cashweb/relay/relay_pb.js` | Generated protocol constructors, including `PayloadEntry` |

The entry directly requires these modules. It preserves namespace objects, module caching and existing export identities; it copies no implementation bodies. `relay.default` is the existing `RelayClient` constructor. There is no wallet default export.

The protocol module exports `Header`, `ProfileEntry`, `Profile`, `PayloadEntry`, `Payload`, `StampOutpoints`, `Stamp`, `Message`, `MessageSet`, `PushError`, `PushErrors`, `MessagePage` and `PayloadPage`, with existing nested enums retained. The smoke's first case checks all thirteen constructors without constructing them.

The database-opening adapter `src/adapters/level-message-store.js` is not imported. Its source calls `createStore()` at module evaluation, which opens a database. The storage class modules are the contract entries.

## Bundling behavior

The configuration uses `target: 'node'`, `output.library.type: 'commonjs2'`, `mode: 'none'`, disabled minification, disabled split/runtime chunks and deterministic module/chunk IDs. It has no loaders and does not resolve TypeScript extensions. It disables Node global emulation, persistent build caching and watch mode.

The `src` alias points to `dist-backend/src`. The externals callback checks this internal alias before the bare-package rule. Relative and absolute module requests remain internal. All other bare requests, including Node built-ins, scoped packages and package subpaths, retain their complete specifier as ordinary CommonJS externals. For example, `src/utils/constants` is bundled, while `@scope/package/subpath` remains `require('@scope/package/subpath')`. The package examples in the pure test are classification strings; no such modules are loaded.

Text traversal of the supplied compiled files found 24 emitted JS modules reachable from the five roots. All internal references resolved in the packet. The full emission has 31 JS files and 31 maps; the seven unreachable JS files include the forbidden adapter, type/interface-only emissions and registry metadata. This proposal follows the genuine reachable graph rather than adding all emitted files as entries.

The configuration itself imports only Node built-ins. Loading it to inspect or test does not import webpack, the entry, compiled application modules or runtime packages, and does not create output.

### Fresh output and evidence

The build's `beforeRun` hook reserves `dist-backend-bundle` with a nonrecursive `mkdirSync`. An existing directory, file or symbolic link at that path makes the build fail. `output.clean` is false, and watch execution is rejected. A failed build may leave an empty or partial reserved directory; preserve it and choose a new isolated project for a retry.

The fixed filename and deterministic ID options do not prove byte-for-byte reproducibility across tools or environments. The controller must protect the isolated staging/output locations from concurrent changes and record the actual output hashes. No previous evidence is deleted by this proposal.

### Source-map limits

`devtool` is false, so the intended output is one `.cjs` file and **no bundle source map**. The 31 existing maps remain separate input evidence. They refer to original TypeScript or generated JavaScript and have no embedded `sourcesContent`. This configuration does not ingest or chain those maps; original-TypeScript mapping for the bundle has not been implemented or demonstrated.

## Import effects and runtime dependencies

The entry is eager. It defines no application instances and invokes no network, wallet or storage operation. Text inspection found no top-level database opening or network connection in its reachable application modules. Import is still consequential:

- The six reachable generated protobuf modules use their existing global bootstrap and register global `proto` symbols through `google-protobuf`.
- Constants allocate ordinary data, including a `Buffer`. URL constants are data, not connection initialization.
- Both storage classes import `level` at module scope. Their calls to open databases remain inside `Open()`.
- The genuine local bitcore source performs its version guard, sets `global._bitcoreXec`, registers networks, initializes its elliptic-curve context and extends existing BN/Point behavior during import. Its guards and implementation remain unchanged.
- Other external package bodies are absent from this packet. Their import-time native loading, file access, environment probes, timers and network-related behavior cannot be established from metadata.

The ten direct package externals in the reachable emitted graph are `atob`, `axios`, `bitcore-lib-xec`, `bluebird`, `btoa`, `google-protobuf`, `isomorphic-ws`, `level`, `node-forge` and `vcf`. Direct Node built-ins are `assert`, `events` and `path`. This list is **not the complete runtime closure**.

Builder must stage and qualify the genuine current transitive closure through normal Node module resolution. In particular:

- Use the current `local_modules/bitcore-lib-xec` source and its real dependencies, preserving all guards. An obsolete installed copy does not meet the contract.
- The admitted `bn.js 4.12.3` and `node-forge 1.4.0` archives were admitted as data, with no runtime qualification.
- `isomorphic-ws` needs its Node `ws` peer. The root requests `ws ^8.21.3`; a nested historical `ws 8.3.0` metadata file does not supply that runtime.
- `level` brings native `leveldown`/binding-loader considerations. Windows/native compatibility remains unverified.
- The admitted webpack 5 tool closure is also required for building. A bundle can be produced with external requests even when the runtime closure is unusable; build success cannot qualify it.

Keep genuine runtime packages external. Do not copy an old `node_modules` tree, substitute fake modules, use `NODE_PATH`, install a require hook, use `Module._compile`, bypass guards or change the production package/lock/configuration files.

## Configuration test and bounded future smoke

`scripts/test-backend-bundle-config.cjs` loads the actual exported configuration using Node built-ins only. It checks the output/alias settings and calls the actual externals function for 36 requests covering aliases, relative paths, POSIX/Windows absolute paths, built-ins, scoped packages, subpaths and similarly named non-alias packages.

The future smoke takes exactly four ordered arguments:

~~~text
--bundle <absolute bundle file path> --sha256 <64 hexadecimal digits>
~~~

It refuses unexpected flags, extra/missing/reordered arguments, malformed hashes, embedded NULs and nonabsolute paths, including Windows drive/root-relative paths. It requires a nonempty regular file, computes its SHA-256 and compares it with the supplied expected digest before ordinary `require(bundlePath)`.

These are sequential file/hash checks, **not atomic path/TOCTOU protection or a security-authentication guarantee**. The bundle hash does not cover external packages. The existing controller owns protected staging, dependency identity, timeout, isolation, capture and termination.

There are exactly three cases:

| Case | Exact bounded work |
| --- | --- |
| `namespace-exports` | Load the real artifact and inspect the five namespaces, existing public constructors and schema methods. |
| `payload-ascii` | `PayloadEntry` kind `text`, body `Finney`; exact wire hex `0a04746578741a0646696e6e6579`. |
| `payload-utf8-zero` | Kind `text/π`, body `A<NUL>café 雪`; exact wire hex `0a07746578742fcf801a0b4100636166c3a920e99baa`. |

The schema defines string kind as field 1 and bytes body as field 3: `setKind/getKind`, `setBody/getBody_asU8`, `serializeBinary` and static `deserializeBinary`. Each vector checks the exact serialized bytes, decoded kind/body, empty headers and reserialized bytes. Kind and body are each bounded to 32 bytes; these bodies are six and eleven bytes.

Only `PayloadEntry` is instantiated. The fixture does not create wallets, clients or stores, open profiles/databases, generate keys, sign/broadcast, initiate connections, spawn children or run storage regressions. It adds no timeout helper or global cleanup.

The fixture emits one concise JSON result identified by `fixture: "backend-bundle-smoke"`. A successful result names all three PASS cases and the checked bundle hash; failure includes the phase/error and sets a nonzero exit code. Import output is left intact. A hang, abrupt exit or missing result is for the existing controller to detect; the fixture cannot certify isolation by itself.

## Builder prerequisites

OM reviews this proposal before Builder applies the five new files to a fresh isolated checkout at the baseline. Preserve all existing source and settings. Place the admitted, previously emitted JS/maps in the existing `dist-backend/` layout without recompiling or overwriting earlier evidence.

The controller must retain the existing environment admission rules and acceptance boundaries in `docs/backend-build.md` and `HANDOFF_CONTEXT.txt`. Unexpected environment settings are rejected under those rules; this proposal grants no environment or guard exception. Use admitted tool/dependency identities, a fresh task-owned workspace and the existing bounded-process/capture/isolation controls. It introduces no controller wrapper.

## Exact proposed Windows commands

Run these only through the existing Builder controller in a **new authorized Windows window**, from the fresh isolated project root. Each Node invocation is a separate controlled process; stop on any nonzero exit, warning requiring review, capture failure or timeout. These command lines do not implement a deadline, isolation, environment admission or process supervision.

Use the already verified Windows Node executable from the baseline build record:

~~~powershell
$NodeExe = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
if ((Get-FileHash -LiteralPath $NodeExe -Algorithm SHA256).Hash.ToLowerInvariant() -ne '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237') {
    throw 'Node executable does not match the baseline Windows build record.'
}
& $NodeExe --version
~~~

Expected version for that identity: Node 24.19.0. This identifies the prior static-build executable; it does not qualify backend runtime behavior.

The following are the exact proposed syntax/configuration commands. Invoke them individually under the controller, checking each exit status:

~~~powershell
& $NodeExe --check .\tooling\backend-build\entry.cjs
& $NodeExe --check .\tooling\backend-build\webpack.config.cjs
& $NodeExe --check .\scripts\test-backend-bundle-config.cjs
& $NodeExe --check .\scripts\test-backend-bundle-smoke.cjs
& $NodeExe .\scripts\test-backend-bundle-config.cjs
~~~

The packet declares webpack and locks 5.76.0, but does not declare or lock webpack-cli. After the genuine webpack 5.76.0 tool closure has been admitted and staged, use its Node API directly. This does not invoke an installer or CLI bootstrap:

~~~powershell
& $NodeExe -e "const webpack = require('webpack'); if (webpack.version !== '5.76.0') throw new Error('Expected admitted webpack 5.76.0'); const compiler = webpack(require('./tooling/backend-build/webpack.config.cjs')); compiler.run((error, stats) => { if (error) console.error(error); if (stats) console.log(stats.toString({ colors: false, all: false, errors: true, warnings: true, assets: true, modules: true, nestedModules: true })); if (error || !stats || stats.hasErrors() || stats.hasWarnings()) process.exitCode = 1; compiler.close((closeError) => { if (closeError) { console.error(closeError); process.exitCode = 1; } }); });"
~~~

Retain stdout, stderr, exit status and the output inventory. Require exactly the expected library asset, no external src/* request, and no adapter/GUI module in the recorded module graph. Preserve any failed output directory; use a fresh isolated project for another attempt.

After a successful, reviewed build, record the artifact hash as the expected identity for subsequent staging:

~~~powershell
$BundlePath = [System.IO.Path]::GetFullPath((Join-Path (Get-Location).ProviderPath 'dist-backend-bundle\finney-backend.cjs'))
$ExpectedBundleSha256 = (Get-FileHash -LiteralPath $BundlePath -Algorithm SHA256).Hash.ToLowerInvariant()
$ExpectedBundleSha256
~~~

The controller must preserve this value in its build record and compare the staged file to it. Do not refresh the expected value from a replacement file at smoke launch. If the artifact moves, use its new absolute path while retaining the recorded digest.

Only after runtime closure admission and a separately authorized controller invocation:

~~~powershell
& $NodeExe .\scripts\test-backend-bundle-smoke.cjs --bundle $BundlePath --sha256 $ExpectedBundleSha256
~~~

The controller supplies concrete path/hash arguments from its record if it does not retain these PowerShell variables. It must require the fixture JSON with status "PASS" and all three named cases, plus normal process exit 0 within its existing bound and successful capture/isolation observations. A PASS line alone does not establish clean termination or isolation.

## Evidence and acceptance limits

The Chat preparation ran on **Linux 6.18.57 x86_64, Node v24.22.3**. All four new CJS files passed `node --check`. The pure configuration test ran **once** and returned:

~~~json
{"fixture":"backend-bundle-config","status":"PASS","classificationCases":36}
~~~

Input bytes were checked against the supplied manifests. No original source file was edited. The Windows webpack build, actual bundle creation/loading, runtime smoke, runtime dependency imports and Windows/native/isolation validation are **UNEXECUTED**. No package was installed and no existing storage regression or static application build was rerun.

The source basis is the supplied `PROPOSED_INTERFACE.json`, `tsconfig.backend.json`, `docs/backend-build.md`, `package.json`, `yarn.lock`, saved `compiled-backend/` files, generated relay schema and current local bitcore source. The proposed entry/configuration and checks are additions only. Local syntax/configuration results do not establish full Finney, VM, cryptographic, network, custody or alpha acceptance.
