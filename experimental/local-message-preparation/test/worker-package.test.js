'use strict'

// Pure predicates, in-memory launch doubles and temporary byte fixtures only.
// No Electron, fork, PowerShell, native addon, package builder or VM is executed.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { registerHooks } = require('node:module')
const { createHash } = require('node:crypto')
const { NODE, ENTRY, MANIFEST, WORKER_PACKAGE_TEXT, WORKER_SOURCES, REQUIRED_PACKAGES,
  validateManifest, checkMainInvocation, checkWorkerInvocation, validateEnvironment,
  validateExecutionEvidence, verifyWorkerTree, launcherOptions, createModuleGuard, boundedLauncher } = require('../app/worker-package')

const hash = value => createHash('sha256').update(value).digest('hex')
const buildId = 'b'.repeat(32)
const runId = 'a'.repeat(32)
const packageRoot = `C:\\FinneyA1Lab\\source\\dist\\local-message-preparation\\builds\\${buildId}\\package\\win-unpacked`
const resourcesPath = packageRoot + '\\resources'
const workerRoot = resourcesPath + '\\finney-worker'

function fixture() {
  const bytes = Object.fromEntries([...WORKER_SOURCES, ...REQUIRED_PACKAGES,
    'node_modules/transitive-runtime/index.js'].map(relative => [relative,
    relative === 'package.json' ? WORKER_PACKAGE_TEXT : 'test bytes: ' + relative + '\n']))
  const manifest = { version: 1, purpose: 'finney-local-preparation-workers', buildId,
    node: { ...NODE }, files: Object.fromEntries(Object.entries(bytes).map(([name, value]) => [name, hash(value)])) }
  return { bytes, manifest }
}

function childSnapshot() {
  return { platform: 'win32', arch: 'x64', version: NODE.version, versions: { node: '24.19.0' },
    execPath: NODE.path, execArgv: [], env: { SystemRoot: 'C:\\Windows', PATH: 'unchanged' },
    argv: [NODE.path, path.win32.join(workerRoot, ENTRY), 'c'.repeat(64), runId, 'client-a'],
    send() {}, disconnect() {}, channel: {}, connected: true }
}

test('package manifest binds the complete worker scope and rejects absent, escaping or ambiguous entries', () => {
  const { manifest } = fixture()
  assert.equal(validateManifest(manifest), manifest)
  for (const mutate of [
    value => { delete value.files[ENTRY] },
    value => { value.files['../outside.js'] = 'd'.repeat(64) },
    value => { value.files['unapproved.js'] = 'd'.repeat(64) },
    value => { value.files['node_modules/CON.js'] = 'd'.repeat(64) },
    value => { value.files['node_modules/trailing./file.js'] = 'd'.repeat(64) },
    value => { value.files['node_modules/Transitive-runtime/index.js'] = 'd'.repeat(64) },
    value => { value.files[MANIFEST] = 'd'.repeat(64) },
    value => { value.files['package.json'] = 'd'.repeat(64) },
    value => { value.node.sha256 = 'd'.repeat(64) },
    value => { value.extra = true },
  ]) {
    const changed = structuredClone(manifest)
    mutate(changed)
    assert.throws(() => validateManifest(changed), /WORKER_PACKAGE_UNAVAILABLE/)
  }
  assert.deepEqual(JSON.parse(WORKER_PACKAGE_TEXT), {
    name: 'finney-local-preparation-worker', version: '0.0.0', private: true, type: 'commonjs',
  })
})

test('main and child admission distinguish fixed Electron package from pinned Node worker', () => {
  const { manifest } = fixture()
  const main = { platform: 'win32', arch: 'x64', type: 'browser', versions: { electron: '44.3.0' },
    argv: [packageRoot + '\\FinneyLocalPreparation.exe'], execArgv: [], env: {},
    execPath: packageRoot + '\\FinneyLocalPreparation.exe' }
  const mainContext = { appPath: resourcesPath + '\\app.asar', resourcesPath, manifest }
  assert.doesNotThrow(() => checkMainInvocation(main, mainContext))
  assert.throws(() => checkMainInvocation({ ...main, type: 'renderer' }, mainContext))
  assert.throws(() => checkMainInvocation({ ...main, execPath: 'C:\\Elsewhere\\FinneyLocalPreparation.exe' }, mainContext))
  assert.throws(() => checkMainInvocation(main, { ...mainContext, appPath: resourcesPath + '\\app' }))
  assert.throws(() => checkMainInvocation({ ...main, env: { ELECTRON_RUN_AS_NODE: '1' } }, mainContext))
  for (const property of ['send', 'disconnect', 'channel', 'connected']) {
    assert.throws(() => checkMainInvocation({ ...main, [property]: true }, mainContext))
  }
  const child = childSnapshot()
  assert.deepEqual(checkWorkerInvocation(child, { workerRoot, manifest }), {
    digest: 'c'.repeat(64), runId, endpoint: 'client-a',
  })
  for (const change of [
    { platform: 'linux' }, { arch: 'arm64' }, { version: 'v24.22.1' },
    { versions: { node: '24.19.0', electron: '44.3.0' } }, { type: 'browser' },
    { execArgv: ['--inspect'] }, { execPath: 'node.exe' }, { connected: false },
    { send: undefined }, { channel: undefined }, { env: { NODE_OPTIONS: '' } },
    { argv: [NODE.path, 'C:\\FinneyA1Lab\\source\\experimental\\two-process-session\\child-entry.cjs'] },
  ]) assert.throws(() => checkWorkerInvocation({ ...child, ...change }, { workerRoot, manifest }))
  for (const [index, value] of [[2, 'invalid-digest'], [3, 'invalid-run'], [4, 'client-c']]) {
    const argv = [...child.argv]
    argv[index] = value
    assert.throws(() => checkWorkerInvocation({ ...child, argv }, { workerRoot, manifest }))
  }
})

test('launch options preserve environment and sealed two-attempt ownership without retry', () => {
  const env = { SystemRoot: 'C:\\Windows', Path: 'caller value', CUSTOM_UNRELATED: 'kept' }
  const options = launcherOptions(workerRoot, env)
  assert.deepEqual(options, { execPath: NODE.path, execArgv: [], cwd: workerRoot, env,
    stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json', detached: false, windowsHide: true })
  assert.notEqual(options.env, env)
  for (const name of ['NODE_OPTIONS', 'node_path', 'ELECTRON_RUN_AS_NODE', 'FINNEY_OVERRIDE', 'CHROME_EXTRA', 'CHROMIUM_EXTRA']) {
    assert.throws(() => validateEnvironment({ ...env, [name]: '' }))
  }
  const calls = []
  const launch = boundedLauncher(endpoint => { calls.push(endpoint); return { endpoint } })
  assert.deepEqual(launch('client-a'), { endpoint: 'client-a' })
  assert.deepEqual(launch('client-b'), { endpoint: 'client-b' })
  assert.throws(() => launch('client-a'))
  assert.deepEqual(calls, ['client-a', 'client-b'])
  let attempted = 0
  const failing = boundedLauncher(() => { attempted++; throw new Error('synthetic failure') })
  assert.throws(() => failing('client-a'))
  assert.throws(() => failing('client-b'))
  assert.equal(attempted, 1)
  const wrongOrder = boundedLauncher(() => assert.fail('must not launch'))
  assert.throws(() => wrongOrder('client-b'))
  assert.throws(() => wrongOrder('client-a'))
})

test('R17-C1 nonnative Electron fork marker is worker-only and retains fixed admission', t => {
  t.diagnostic(JSON.stringify({ version: process.version, platform: process.platform,
    arch: process.arch, execPath: process.execPath, nativeExecution: false }))
  const { manifest } = fixture()
  const context = { workerRoot, manifest }
  const main = { platform: 'win32', arch: 'x64', type: 'browser', versions: { electron: '44.3.0' },
    argv: [packageRoot + '\\FinneyLocalPreparation.exe'], execArgv: [], env: { SystemRoot: 'C:\\Windows', CUSTOM_UNRELATED: 'kept' },
    execPath: packageRoot + '\\FinneyLocalPreparation.exe' }
  const mainContext = { appPath: resourcesPath + '\\app.asar', resourcesPath, manifest }
  assert.doesNotThrow(() => checkMainInvocation(main, mainContext))
  const options = launcherOptions(workerRoot, main.env)
  assert.equal(options.execPath, NODE.path)
  assert.equal(Object.hasOwn(options.env, 'ELECTRON_RUN_AS_NODE'), false)
  // Electron 44.3.0 wraps even external-execPath fork; Node enumerates inherited
  // environment properties into the child's process.env. No fork runs here.
  const wrappedEnvironment = Object.create(options.env)
  wrappedEnvironment.ELECTRON_RUN_AS_NODE = '1'
  const childEnvironment = {}
  for (const name in wrappedEnvironment) childEnvironment[name] = wrappedEnvironment[name]
  assert.deepEqual(childEnvironment, { ...main.env, ELECTRON_RUN_AS_NODE: '1' })
  assert.deepEqual(options.env, main.env)
  const child = { ...childSnapshot(), env: childEnvironment }
  assert.deepEqual(checkWorkerInvocation(child, context), {
    digest: 'c'.repeat(64), runId, endpoint: 'client-a',
  })
  for (const value of ['1', '0', '', 'true', '01', ' 1', '1 ', 1, 0, true, null, undefined]) {
    const env = { ...main.env, ELECTRON_RUN_AS_NODE: value }
    assert.throws(() => checkMainInvocation({ ...main, env }, mainContext), /WORKER_PACKAGE_UNAVAILABLE/)
    assert.throws(() => launcherOptions(workerRoot, env), /WORKER_PACKAGE_UNAVAILABLE/)
    if (value !== '1') assert.throws(() => checkWorkerInvocation({ ...child, env }, context), /WORKER_PACKAGE_UNAVAILABLE/)
  }
  for (const name of ['electron_run_as_node', 'Electron_RUN_AS_NODE', 'ELECTRON_EXTRA',
    'NODE_OPTIONS', 'NODE_PATH', 'node_extra_ca_certs', 'FINNEY_LIVE', 'CHROME_EXTRA', 'CHROMIUM_EXTRA']) {
    const env = { ...childEnvironment, [name]: '1' }
    assert.throws(() => checkWorkerInvocation({ ...child, env }, context), /WORKER_PACKAGE_UNAVAILABLE/)
    assert.throws(() => checkMainInvocation({ ...main, env }, mainContext), /WORKER_PACKAGE_UNAVAILABLE/)
    assert.throws(() => launcherOptions(workerRoot, env), /WORKER_PACKAGE_UNAVAILABLE/)
  }
  for (const change of [
    { platform: 'linux' }, { arch: 'arm64' }, { version: 'v24.22.1' },
    { versions: { node: '24.19.0', electron: '44.3.0' } }, { type: 'browser' },
    { execPath: main.execPath }, { execPath: 'C:\\Elsewhere\\node.exe' }, { execArgv: ['--inspect'] },
    { argv: [main.execPath, ...child.argv.slice(1)] },
    { argv: [NODE.path, 'C:\\Elsewhere\\worker-entry.cjs', ...child.argv.slice(2)] },
    { argv: [...child.argv, '--extra'] }, { argv: child.argv.slice(0, 4) },
    { connected: false }, { send: undefined }, { disconnect: undefined }, { channel: undefined },
  ]) assert.throws(() => checkWorkerInvocation({ ...child, ...change }, context), /WORKER_PACKAGE_UNAVAILABLE/)
  for (const [index, value] of [[2, 'invalid-digest'], [3, 'invalid-run'], [4, 'client-c']]) {
    const argv = [...child.argv]
    argv[index] = value
    assert.throws(() => checkWorkerInvocation({ ...child, argv }, context), /WORKER_PACKAGE_UNAVAILABLE/)
  }
  assert.throws(() => checkWorkerInvocation(child, { ...context, workerRoot: 'C:\\Elsewhere' }), /WORKER_PACKAGE_UNAVAILABLE/)
  for (const mutate of [
    value => { value.node.sha256 = 'd'.repeat(64) },
    value => { value.node.path = 'C:\\Elsewhere\\node.exe' },
    value => { value.node.version = 'v24.22.1' },
    value => { delete value.files[ENTRY] },
  ]) {
    const changed = structuredClone(manifest)
    mutate(changed)
    assert.throws(() => checkWorkerInvocation(child, { workerRoot, manifest: changed }), /WORKER_PACKAGE_UNAVAILABLE/)
  }
})

test('offline execution evidence retains all existing isolation fields', () => {
  const evidence = { version: 1, phase: 'offline', platform: 'windows-x64', disposable: true,
    personalDataPresent: false, hostCredentialsPresent: false, sharedClipboard: false,
    sensitiveMounts: [], evidenceDirectory: 'C:\\FinneyA1Lab\\evidence', ownerApproval: 'fixture-only' }
  assert.doesNotThrow(() => validateExecutionEvidence(evidence))
  for (const change of [{ version: 2 }, { phase: 'online' }, { platform: 'linux' }, { disposable: false },
    { personalDataPresent: true }, { hostCredentialsPresent: true }, { sharedClipboard: true },
    { sensitiveMounts: ['host'] }, { evidenceDirectory: 'C:\\elsewhere' }, { ownerApproval: '' }]) {
    assert.throws(() => validateExecutionEvidence({ ...evidence, ...change }))
  }
})

function temporaryFixture(t, prefix) {
  const rawTemp = os.tmpdir()
  const canonicalTemp = fs.realpathSync.native(rawTemp)
  const temporary = fs.mkdtempSync(path.join(canonicalTemp, prefix))
  assert.equal(fs.realpathSync.native(temporary), temporary)
  t.diagnostic(JSON.stringify({ rawTemp, canonicalTemp, temporary }))
  return temporary
}

test('physical closure rejects changed, missing, extra, hardlinked and manifest-mismatched bytes', t => {
  const temporary = temporaryFixture(t, 'finney-worker-contract-')
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'worker')
  fs.mkdirSync(root)
  const { bytes, manifest } = fixture()
  for (const [relative, value] of Object.entries(bytes)) {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, value)
  }
  const manifestBytes = JSON.stringify(manifest, null, 2) + '\n'
  fs.writeFileSync(path.join(root, MANIFEST), manifestBytes)
  assert.doesNotThrow(() => verifyWorkerTree(root, manifest))
  const aliasRoot = path.join(os.tmpdir(), path.basename(temporary), 'worker')
  const aliasExercised = aliasRoot.toLowerCase() !== root.toLowerCase()
  if (aliasExercised) {
    assert.equal(fs.realpathSync.native(aliasRoot), root)
    assert.throws(() => verifyWorkerTree(aliasRoot, manifest), /WORKER_PACKAGE_UNAVAILABLE/)
  }
  t.diagnostic(JSON.stringify({ aliasRoot, canonicalRoot: root, aliasExercised }))
  const entry = path.join(root, ENTRY)
  fs.writeFileSync(entry, 'tampered')
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.writeFileSync(entry, bytes[ENTRY])
  fs.unlinkSync(entry)
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.writeFileSync(entry, bytes[ENTRY])
  fs.writeFileSync(path.join(root, 'extra.js'), 'extra')
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.unlinkSync(path.join(root, 'extra.js'))
  fs.mkdirSync(path.join(root, 'extra-directory'))
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.rmdirSync(path.join(root, 'extra-directory'))
  fs.writeFileSync(path.join(root, MANIFEST), manifestBytes + ' ')
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.writeFileSync(path.join(root, MANIFEST), manifestBytes)
  fs.linkSync(entry, path.join(temporary, 'hardlink'))
  assert.throws(() => verifyWorkerTree(root, manifest))
  fs.unlinkSync(path.join(temporary, 'hardlink'))
  assert.doesNotThrow(() => verifyWorkerTree(root, manifest))
})

test('physical closure rejects symlinked bytes when the host permits creating the fixture', t => {
  const temporary = temporaryFixture(t, 'finney-worker-symlink-')
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'worker')
  fs.mkdirSync(root)
  const { bytes, manifest } = fixture()
  for (const [relative, value] of Object.entries(bytes)) {
    const target = path.join(root, relative)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, value)
  }
  fs.writeFileSync(path.join(root, MANIFEST), JSON.stringify(manifest, null, 2) + '\n')
  const entry = path.join(root, ENTRY)
  fs.renameSync(entry, path.join(temporary, 'outside-entry'))
  try {
    fs.symlinkSync(path.join(temporary, 'outside-entry'), entry)
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') {
      t.skip('Windows account cannot create the symlink fixture (EPERM); symlink refusal was not exercised')
      return
    }
    throw error
  }
  assert.throws(() => verifyWorkerTree(root, manifest))
})

test('module guard permits builtins and exact bound files and rejects external or modified resolutions', t => {
  const temporary = temporaryFixture(t, 'finney-worker-resolver-')
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'worker')
  fs.mkdirSync(root)
  const entry = path.join(root, 'entry.cjs')
  const outside = path.join(temporary, 'outside.cjs')
  const bytes = 'module.exports = 42\n'
  fs.writeFileSync(entry, bytes)
  fs.writeFileSync(outside, bytes)
  const guard = createModuleGuard(root, { 'entry.cjs': hash(bytes) })
  const resolve = url => guard.resolve('test', {}, () => ({ url }))
  assert.deepEqual(resolve('node:fs'), { url: 'node:fs' })
  const entryUrl = pathToFileURL(entry).href
  assert.deepEqual(resolve(entryUrl), { url: entryUrl })
  for (const url of [pathToFileURL(outside).href, entryUrl + '?alternate', entryUrl + '#alternate',
    'data:text/javascript,export default 42', 'https://example.invalid/module.js', 'node:nonexistent']) {
    assert.throws(() => resolve(url))
  }
  fs.writeFileSync(entry, 'module.exports = 43\n')
  assert.throws(() => resolve(entryUrl))
})

test('actual synchronous loader hook confines both CommonJS require and ESM import in pure fixtures', async t => {
  assert.equal(typeof registerHooks, 'function')
  const temporary = temporaryFixture(t, 'finney-worker-hook-')
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const root = path.join(temporary, 'worker')
  fs.mkdirSync(root)
  const files = { 'allowed.cjs': 'module.exports = 42\n', 'allowed.mjs': 'export const value = 43\n' }
  for (const [name, bytes] of Object.entries(files)) fs.writeFileSync(path.join(root, name), bytes)
  const outside = path.join(temporary, 'outside.cjs')
  fs.writeFileSync(outside, 'module.exports = 44\n')
  const hook = registerHooks(createModuleGuard(root,
    Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, hash(bytes)]))))
  try {
    assert.equal(require(path.join(root, 'allowed.cjs')), 42)
    assert.equal((await import(pathToFileURL(path.join(root, 'allowed.mjs')).href)).value, 43)
    assert.throws(() => require(outside), /WORKER_PACKAGE_UNAVAILABLE/)
    await assert.rejects(import(pathToFileURL(outside).href), /WORKER_PACKAGE_UNAVAILABLE/)
  } finally { hook.deregister() }
})
