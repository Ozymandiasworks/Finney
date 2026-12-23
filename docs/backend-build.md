# Backend source build

`tsconfig.backend.json` builds the explicit Wallet, RelayClient, storage and protocol source set into `dist-backend/`. It is a static CommonJS build, separate from the desktop/GUI build. It does not launch Finney or run tests.

## Qualified inputs

Use a fresh, isolated project containing the exact maintained configuration, its committed source inputs, and an already qualified dependency snapshot. Preserve the source layout and every genuine declaration file named by the configuration. Verify the source revision and the dependency file hashes against the build record before compiling.

| Tool or declaration package | Tested version |
| --- | --- |
| Node.js, Windows x64 | 24.19.0 |
| TypeScript | 5.7.3 |
| `@types/node` | 24.10.1 |
| `undici-types` | 7.16.0 |

The tested Windows Node executable has SHA-256 `3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237`. The compiler and complete dependency snapshot must also match their approved file manifests; version labels alone are insufficient. Node declarations use their `ts5.7` compatibility entry with this compiler.

The current root package requests TypeScript `^4.7.4` and `@types/node` `^16.11.11`, alongside Chronik `4.3.0`. That older compiler/declaration combination is not qualified for this build; TypeScript 4.7.4 rejected Chronik's generic `Uint8Array` declaration. Adding this configuration does not migrate the production dependencies, lockfile, shared TypeScript configuration or GUI toolchain. A normal root install is not a substitute for the qualified snapshot. These instructions do not install, download or upgrade packages.

## Build

Work from the isolated project root, with `tsconfig.backend.json`, `src/` and the qualified `node_modules/` present. The `node` command below must resolve to the verified executable above; otherwise invoke that executable by its absolute path. Use the local compiler file directly, not a global compiler or an install-on-demand command.

Before launch:

- Require `dist-backend/` to be absent. Preserve earlier output and select a new project directory if it already exists; do not delete or reuse evidence.
- Set `NODE_DISABLE_COMPILE_CACHE=1` only for the compiler child. Set that child's `TMP` and `TEMP` to the same fresh, task-owned temporary directory. Keep the parent/user environment and existing caches unchanged.
- Reject nonempty `NODE_OPTIONS`, `NODE_PATH`, `NODE_COMPILE_CACHE`, `NODE_V8_COVERAGE`, `ELECTRON_RUN_AS_NODE`, `NODE_EXTRA_CA_CERTS`, `LEVELDOWN_PREBUILD`, `PREBUILDS_ONLY`, `LIBC` and `ARM_VERSION`. Do not silently strip unexpected settings and continue.
- Record the exact executable, arguments, working directory, relevant child environment, source/dependency identities and output locations. Preserve stdout, stderr, exit status and timeout/capture outcomes.

```text
node node_modules/typescript/lib/tsc.js -p tsconfig.backend.json --pretty false --listFiles --listEmittedFiles
```

This direct compiler command does not enforce directory freshness, environment checks or a process deadline. The invoking environment must enforce those prerequisites and capture the result. The reference build used a 90-second owned-process limit and a separate five-second output-drain limit; no additional repository wrapper is supplied.

On failure, preserve the diagnostics and any output, then stop. `noEmitOnError` prevents this invocation's emission on type errors; it does not remove stale files from an earlier attempt. A populated output directory alone never proves a successful current build.

## Output and limits

The configuration retains strict TypeScript checking with `skipLibCheck: false`, ES2017, ES2019 plus DOM libraries, and source maps. Checked-in generated protocol JavaScript is included with `allowJs: true` and `checkJs: false`, consistent with the existing source preset. Those JavaScript files are parsed and emitted, not newly type-checked or executed.

`baseUrl` and the `src/*` path mapping provide compile-time resolution. TypeScript does not rewrite the resulting bare `src/...` imports. This build supplies no runtime alias resolver and the emitted files are not a standalone executable application. Source maps relate emitted files to the source; they are not behavioral test evidence.

Audit the compiler's resolved-file and emitted-file lists against the qualified project. Verify original inputs remain unchanged, inspect the task temporary directory, and retain exact output hashes and raw diagnostics. A final empty temporary directory is not evidence that all transient or system-wide effects were observed.

The maintained bitcore declaration and genuine `@types/node-forge` declarations support static checking only. The legacy installed bitcore runtime metadata and node-forge 1.3.0 do not satisfy the current source runtime requirements (including node-forge `^1.4.0`) and were excluded from the qualified static build. Do not substitute them to make the output runnable. Runtime dependencies, aliases and native/cryptographic compatibility require separate qualification.

A successful compile does not establish Wallet or RelayClient initialization, protocol behavior, key custody, signing, transaction handling, network isolation, desktop/GUI/VM operation or release readiness. Preserve separately qualified runtime artifacts; do not replace them with these emissions without their own verification.
