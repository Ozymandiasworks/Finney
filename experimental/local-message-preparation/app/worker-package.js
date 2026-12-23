'use strict'

// Package-bound admission for this app only. The loose-checkout Task1 fixture
// admission remains unchanged. No native endpoint is imported by this module.
const fs = require('node:fs')
// Electron's patched fs intentionally handles the one inside-ASAR read below.
// All physical admission uses Electron's built-in original-fs, or ordinary fs
// in the pinned Node child/build. No global process.noAsar switch is changed.
const io = process.versions?.electron ? require('original-fs') : fs
const path = require('node:path')
const { createHash } = require('node:crypto')
const { fileURLToPath } = require('node:url')
const { isBuiltin, registerHooks } = require('node:module')

const NODE = Object.freeze({ path: 'C:\\Program Files\\nodejs\\node.exe',
  version: 'v24.19.0', sha256: '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237' })
const LAB = 'C:\\FinneyA1Lab'
const BUILDS = LAB + '\\source\\dist\\local-message-preparation\\builds'
const MANIFEST = 'worker-manifest.json'
const WORKER_PACKAGE_TEXT = '{"name":"finney-local-preparation-worker","version":"0.0.0","private":true,"type":"commonjs"}\n'
const ENTRY = 'experimental/local-message-preparation/app/worker-entry.cjs'
const WORKER_SOURCES = Object.freeze([
  'package.json', // closes Node's package scope inside this verified tree
  ENTRY,
  'experimental/local-message-preparation/app/worker-package.js',
  'experimental/local-message-preparation/app/inspect-boundary.ps1',
  'experimental/two-process-session/worker.js',
  'experimental/two-process-session/protocol.js',
  'experimental/two-client-session/client.js',
  'experimental/two-client-session/memory-state.js',
  'experimental/two-client-session/text-payload.js',
  'experimental/message-artifacts/artifact-store.js',
  'src-electron/signal-profile.js',
  'src-electron/signal-profile-bundle.js',
  'src-electron/signal-store.js',
  'src/cashweb/relay/relay_pb.js',
])
const REQUIRED_PACKAGES = Object.freeze([
  'node_modules/@signalapp/libsignal-client/package.json',
  'node_modules/@signalapp/libsignal-client/dist/index.js',
  'node_modules/@signalapp/libsignal-client/dist/index.d.ts',
  'node_modules/@signalapp/libsignal-client/prebuilds/win32-x64/@signalapp+libsignal-client.node',
  'node_modules/google-protobuf/package.json',
  'node_modules/google-protobuf/google-protobuf.js',
])
const MAX_MANIFEST_BYTES = 16777216
const MAX_FILES = 50000
const MAX_BYTES = 2147483648
const HASH = /^[0-9a-f]{64}$/
const RUN = /^[0-9a-f]{32}$/
const ENDPOINTS = Object.freeze(['client-a', 'client-b'])
const hash = bytes => createHash('sha256').update(bytes).digest('hex')

function refuse() {
  const error = new Error('WORKER_PACKAGE_UNAVAILABLE')
  error.code = 'WORKER_PACKAGE_UNAVAILABLE'
  throw error
}

function keys(value, expected) {
  if (!value || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== expected.length ||
      Reflect.ownKeys(value).some(key => !expected.includes(key))) refuse()
  for (const key of expected) {
    if (!Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value')) refuse()
  }
}

function relativeName(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9@+_. /-]+$/.test(value)) refuse()
  const parts = value.split('/')
  if (parts.length > 32 || parts.some(part => !part || part === '.' || part === '..' ||
      /[. ]$/.test(part) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))) refuse()
}

function validateManifest(value) {
  keys(value, ['version', 'purpose', 'buildId', 'node', 'files'])
  keys(value.node, ['path', 'version', 'sha256'])
  if (value.version !== 1 || value.purpose !== 'finney-local-preparation-workers' ||
      typeof value.buildId !== 'string' || !RUN.test(value.buildId) ||
      Object.keys(NODE).some(key => value.node[key] !== NODE[key]) ||
      !value.files || Object.getPrototypeOf(value.files) !== Object.prototype) refuse()
  const names = Reflect.ownKeys(value.files)
  if (names.length > MAX_FILES || names.length < WORKER_SOURCES.length + REQUIRED_PACKAGES.length) refuse()
  const insensitive = new Set()
  for (const name of names) {
    relativeName(name)
    if (name === MANIFEST || (!WORKER_SOURCES.includes(name) && !name.startsWith('node_modules/')) ||
        !Object.hasOwn(Object.getOwnPropertyDescriptor(value.files, name), 'value') ||
        typeof value.files[name] !== 'string' || !HASH.test(value.files[name]) ||
        insensitive.has(name.toLowerCase())) refuse()
    insensitive.add(name.toLowerCase())
  }
  for (const required of [...WORKER_SOURCES, ...REQUIRED_PACKAGES]) {
    if (!Object.hasOwn(value.files, required)) refuse()
  }
  if (value.files['package.json'] !== hash(WORKER_PACKAGE_TEXT)) refuse()
  return value
}

function packageRoot(buildId) {
  if (typeof buildId !== 'string' || !RUN.test(buildId)) refuse()
  return path.win32.join(BUILDS, buildId, 'package', 'win-unpacked')
}

function same(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase()
}

function validateEnvironment(environment) {
  if (!environment || typeof environment !== 'object' ||
      Object.keys(environment).some(name => /^(FINNEY_|ELECTRON_|NODE_|CHROME_|CHROMIUM_)/i.test(name))) refuse()
}

function validateWorkerEnvironment(environment) {
  if (!environment || typeof environment !== 'object' ||
      Object.keys(environment).some(name => /^(FINNEY_|ELECTRON_|NODE_|CHROME_|CHROMIUM_)/i.test(name) &&
        !(name === 'ELECTRON_RUN_AS_NODE' && environment[name] === '1'))) refuse()
}

function checkMainInvocation(snapshot, { appPath, resourcesPath, manifest }) {
  validateManifest(manifest)
  validateEnvironment(snapshot.env)
  const expected = packageRoot(manifest.buildId)
  if (snapshot.platform !== 'win32' || snapshot.arch !== 'x64' || snapshot.type !== 'browser' ||
      snapshot.versions?.electron !== '44.3.0' || !Array.isArray(snapshot.argv) || snapshot.argv.length !== 1 ||
      !Array.isArray(snapshot.execArgv) || snapshot.execArgv.length !== 0 ||
      typeof snapshot.send !== 'undefined' || typeof snapshot.disconnect !== 'undefined' ||
      typeof snapshot.channel !== 'undefined' || typeof snapshot.connected !== 'undefined' ||
      !same(snapshot.execPath, path.win32.join(expected, 'FinneyLocalPreparation.exe')) ||
      !same(resourcesPath, path.win32.join(expected, 'resources')) ||
      !same(appPath, path.win32.join(resourcesPath, 'app.asar'))) refuse()
}

function checkWorkerInvocation(snapshot, { workerRoot, manifest }) {
  validateManifest(manifest)
  if (snapshot.platform !== 'win32' || snapshot.arch !== 'x64' || snapshot.version !== NODE.version ||
      !snapshot.versions || snapshot.versions.electron || typeof snapshot.type !== 'undefined' ||
      !same(snapshot.execPath, NODE.path) || !Array.isArray(snapshot.execArgv) || snapshot.execArgv.length !== 0 ||
      !Array.isArray(snapshot.argv) || snapshot.argv.length !== 5 ||
      !same(snapshot.argv[0], NODE.path) || !same(snapshot.argv[1], path.win32.join(workerRoot, ENTRY)) ||
      typeof snapshot.argv[2] !== 'string' || !HASH.test(snapshot.argv[2]) ||
      typeof snapshot.argv[3] !== 'string' || !RUN.test(snapshot.argv[3]) ||
      !ENDPOINTS.includes(snapshot.argv[4]) ||
      !same(workerRoot, path.win32.join(packageRoot(manifest.buildId), 'resources', 'finney-worker')) ||
      typeof snapshot.send !== 'function' || typeof snapshot.disconnect !== 'function' ||
      !snapshot.channel || typeof snapshot.channel !== 'object' || snapshot.connected !== true) refuse()
  validateWorkerEnvironment(snapshot.env)
  return Object.freeze({ digest: snapshot.argv[2], runId: snapshot.argv[3], endpoint: snapshot.argv[4] })
}

function checkedPath(target, directory) {
  const stat = io.lstatSync(target)
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
      !same(io.realpathSync.native(target), path.resolve(target))) refuse()
  return stat
}

function checkedParents(target) {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    checkedPath(current, true)
    if (current === path.dirname(current)) return
  }
}

function readManifest(filename, digest) {
  const stat = checkedPath(filename, false)
  if (stat.size < 1 || stat.size > MAX_MANIFEST_BYTES) refuse()
  const bytes = io.readFileSync(filename)
  if (digest !== undefined && (typeof digest !== 'string' || !HASH.test(digest) || hash(bytes) !== digest)) refuse()
  return { bytes, value: validateManifest(JSON.parse(bytes.toString('utf8'))) }
}

function verifyWorkerTree(workerRoot, manifest, manifestDigest = hash(Buffer.from(JSON.stringify(manifest, null, 2) + '\n'))) {
  validateManifest(manifest)
  if (typeof manifestDigest !== 'string' || !HASH.test(manifestDigest)) refuse()
  checkedParents(workerRoot)
  let bytes = 0
  let entries = 0
  const found = new Set()
  const directories = new Set([''])
  for (const relative of Object.keys(manifest.files)) {
    const parts = relative.split('/')
    for (let length = 1; length < parts.length; length++) directories.add(parts.slice(0, length).join('/'))
  }
  function visit(directory, depth) {
    if (depth > 32) refuse()
    checkedPath(directory, true)
    for (const name of io.readdirSync(directory)) {
      if (++entries > MAX_FILES) refuse()
      const target = path.join(directory, name)
      const stat = io.lstatSync(target)
      const relative = path.relative(workerRoot, target).replaceAll(path.sep, '/')
      if (stat.isDirectory() && !stat.isSymbolicLink()) {
        if (!directories.has(relative)) refuse()
        visit(target, depth + 1)
        continue
      }
      const checked = checkedPath(target, false)
      if ((bytes += checked.size) > MAX_BYTES || found.size >= MAX_FILES + 1 || found.has(relative)) refuse()
      found.add(relative)
      const expected = relative === MANIFEST ? manifestDigest : manifest.files[relative]
      if ((relative !== MANIFEST && !Object.hasOwn(manifest.files, relative)) ||
          hash(io.readFileSync(target)) !== expected) refuse()
    }
  }
  visit(workerRoot, 0)
  if (found.size !== Object.keys(manifest.files).length + 1 || !found.has(MANIFEST)) refuse()
  for (const name of Object.keys(manifest.files)) if (!found.has(name)) refuse()
}

function validateExecutionEvidence(evidence) {
  if (!evidence || evidence.version !== 1 || evidence.phase !== 'offline' || evidence.platform !== 'windows-x64' ||
      evidence.disposable !== true || evidence.personalDataPresent !== false ||
      evidence.hostCredentialsPresent !== false || evidence.sharedClipboard !== false ||
      !Array.isArray(evidence.sensitiveMounts) || evidence.sensitiveMounts.length !== 0 ||
      evidence.evidenceDirectory !== LAB + '\\evidence' ||
      typeof evidence.ownerApproval !== 'string' || evidence.ownerApproval.trim().length < 1) refuse()
}

function executionEvidence() {
  checkedParents(LAB)
  const filename = LAB + '\\execution-approval.json'
  const stat = checkedPath(filename, false)
  if (stat.size < 1 || stat.size > 16384) refuse()
  const value = JSON.parse(io.readFileSync(filename, 'utf8'))
  validateExecutionEvidence(value)
  checkedPath(value.evidenceDirectory, true)
}

function pinnedNode() {
  checkedParents(path.dirname(NODE.path))
  checkedPath(NODE.path, false)
  if (hash(io.readFileSync(NODE.path)) !== NODE.sha256) refuse()
}

function launcherOptions(workerRoot, environment) {
  validateEnvironment(environment)
  return { execPath: NODE.path, execArgv: [], cwd: workerRoot, env: { ...environment },
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json', detached: false, windowsHide: true }
}

function createModuleGuard(workerRoot, files) {
  if (typeof workerRoot !== 'string' || !path.isAbsolute(workerRoot) ||
      !files || Object.getPrototypeOf(files) !== Object.prototype ||
      Object.keys(files).length < 1 || Object.keys(files).length > MAX_FILES) refuse()
  const allowed = Object.freeze({ ...files })
  for (const [name, digest] of Object.entries(allowed)) {
    relativeName(name)
    if (typeof digest !== 'string' || !HASH.test(digest)) refuse()
  }
  return Object.freeze({
    resolve(specifier, context, nextResolve) {
      const result = nextResolve(specifier, context)
      if (!result || typeof result.url !== 'string') refuse()
      if (result.url.startsWith('node:')) {
        if (!isBuiltin(result.url)) refuse()
        return result
      }
      const url = new URL(result.url)
      if (url.protocol !== 'file:' || url.hostname || url.search || url.hash || url.username || url.password) refuse()
      const target = fileURLToPath(url)
      const relative = path.relative(workerRoot, target).replaceAll(path.sep, '/')
      relativeName(relative)
      if (!Object.hasOwn(allowed, relative)) refuse()
      checkedParents(path.dirname(target))
      checkedPath(target, false)
      if (hash(io.readFileSync(target)) !== allowed[relative]) refuse()
      return result
    },
  })
}

function boundedLauncher(launch) {
  if (typeof launch !== 'function') refuse()
  let calls = 0
  let failed = false
  return Object.freeze(function spawnChild(endpoint) {
    if (failed || calls >= 2 || endpoint !== ENDPOINTS[calls]) { failed = true; refuse() }
    calls += 1 // attempted launches, including failures, are never reusable
    try { return launch(endpoint) } catch (error) { failed = true; throw error }
  })
}

function createWorkerLauncher({ appPath, resourcesPath, runId, fork, inspectRun } = {}) {
  if (typeof appPath !== 'string' || typeof resourcesPath !== 'string' ||
      typeof runId !== 'string' || !RUN.test(runId) || typeof fork !== 'function' || typeof inspectRun !== 'function') refuse()
  // Electron reads the archive copy. The plain Node workers cannot read ASAR.
  const archiveBytes = fs.readFileSync(path.join(appPath, MANIFEST))
  if (archiveBytes.length < 1 || archiveBytes.length > MAX_MANIFEST_BYTES) refuse()
  const manifest = validateManifest(JSON.parse(archiveBytes.toString('utf8')))
  checkMainInvocation(process, { appPath, resourcesPath, manifest })
  const digest = hash(archiveBytes)
  const workerRoot = path.join(resourcesPath, 'finney-worker')
  return boundedLauncher(endpoint => {
      checkMainInvocation(process, { appPath, resourcesPath, manifest })
      checkedPath(appPath, false)
      checkedParents(resourcesPath)
      executionEvidence()
      readManifest(path.join(workerRoot, MANIFEST), digest)
      verifyWorkerTree(workerRoot, manifest, digest)
      pinnedNode()
      inspectRun() // fixed trusted-main retained ACL/firewall check, never renderer supplied
      return fork(path.join(workerRoot, ENTRY), [digest, runId, endpoint], launcherOptions(workerRoot, process.env))
  })
}

function inspectRetained(workerRoot, runId, spawnSync) {
  if (typeof runId !== 'string' || !RUN.test(runId) || typeof spawnSync !== 'function') refuse()
  const script = io.readFileSync(path.join(workerRoot, 'experimental/local-message-preparation/app/inspect-boundary.ps1'), 'utf8')
  const input = '& {\n' + script + "\n} -RunId '" + runId + "' -Phase 'retained'\n"
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(input, 'utf16le').toString('base64')], {
      windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 8192,
      cwd: 'C:\\Windows\\System32',
      env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows',
        PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' },
    })
  if (result.error || result.status !== 0 || typeof result.stdout !== 'string') refuse()
  const record = JSON.parse(result.stdout.trim())
  if (record.version !== 1 || record.phase !== 'retained' || record.runId !== runId ||
      record.runRoot !== path.win32.join(LAB, 'local-message-preparation', 'runs', runId) ||
      record.outbound !== 'block' || record.outboundAllowRules !== 0) refuse()
}

function admitWorker(spawnSync) {
  const workerRoot = path.resolve(__dirname, '../../..')
  const digest = process.argv[2]
  const { value: manifest } = readManifest(path.join(workerRoot, MANIFEST), digest)
  const identity = checkWorkerInvocation(process, { workerRoot, manifest })
  verifyWorkerTree(workerRoot, manifest, identity.digest)
  pinnedNode()
  executionEvidence()
  inspectRetained(workerRoot, identity.runId, spawnSync)
  // Node 24.19's synchronous hooks apply to subsequent require and import. An
  // undeclared/missing dependency must not resolve through ancestor checkout or
  // global package directories. This is code admission, not a hostile-code sandbox.
  if (typeof registerHooks !== 'function') refuse()
  registerHooks(createModuleGuard(workerRoot, manifest.files))
  const signalRoot = path.join(workerRoot, 'node_modules/@signalapp/libsignal-client')
  const protobufRoot = path.join(workerRoot, 'node_modules/google-protobuf')
  const signalEntry = require.resolve('@signalapp/libsignal-client')
  if (!same(signalEntry, path.join(signalRoot, 'dist/index.js')) ||
      !same(require.resolve('google-protobuf'), path.join(protobufRoot, 'google-protobuf.js')) ||
      JSON.parse(io.readFileSync(path.join(signalRoot, 'package.json'), 'utf8')).version !== '0.102.1' ||
      JSON.parse(io.readFileSync(path.join(protobufRoot, 'package.json'), 'utf8')).version !== '3.19.1') refuse()
  const artifactRoot = path.win32.join(LAB, 'local-message-preparation', 'runs', identity.runId, 'artifacts', identity.endpoint)
  checkedParents(artifactRoot)
  if (io.readdirSync(artifactRoot).length !== 0) refuse()
  return Object.freeze({ ...identity, signalEntry, artifactRoot })
}

module.exports = { NODE, MANIFEST, ENTRY, WORKER_PACKAGE_TEXT, WORKER_SOURCES, REQUIRED_PACKAGES, validateManifest,
  checkMainInvocation, checkWorkerInvocation, validateEnvironment, validateExecutionEvidence,
  verifyWorkerTree, launcherOptions, createModuleGuard, boundedLauncher, createWorkerLauncher, admitWorker }
