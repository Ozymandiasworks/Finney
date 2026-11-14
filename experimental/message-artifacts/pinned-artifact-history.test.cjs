'use strict'
// Usage: node experimental/message-artifacts/pinned-artifact-history.test.cjs <fresh-absolute-fixture-root>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { createArtifactStore } = require('./artifact-store')
const { createPublicReferenceStore } = require('./public-reference-store')
const { openPinnedArtifactHistory: openHistory } = require('./pinned-artifact-history')

const fixtures = process.argv[2]
if (process.argv.length !== 3 || typeof fixtures !== 'string' || !path.isAbsolute(fixtures)) {
  throw new Error('FRESH_ABSOLUTE_FIXTURE_ROOT_REQUIRED')
}
fs.mkdirSync(fixtures)
const started = performance.now(), rows = []
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const requestId = 'a'.repeat(32)
const wire = ids => JSON.stringify({ version: 1, requestId, ids })
const denied = (code, correlation = null) => ({ version: 1, requestId: correlation, ok: false, code })
let serial = 0
function budget() { if (performance.now() - started > 90000) throw new Error('COOPERATIVE_TEST_BUDGET') }
function check(name, kind, operation) {
  budget()
  try { operation(); rows.push({ name, kind, passed: true }) }
  catch (error) { rows.push({ name, kind, passed: false, error: String(error.stack || error) }) }
  budget()
}
function fixture(count = 2) {
  const root = path.join(fixtures, 'case-' + (++serial))
  fs.mkdirSync(root)
  const referenceRoot = path.join(root, 'references'), artifactRoot = path.join(root, 'artifacts')
  fs.mkdirSync(referenceRoot); fs.mkdirSync(artifactRoot)
  const network = 'xec-regtest', profile = 'client-b'
  const artifacts = createArtifactStore({ root: artifactRoot, network, profile })
  const references = createPublicReferenceStore({ root: referenceRoot, network, profile })
  const payloads = Array.from({ length: count }, (_, i) => Buffer.from('PUBLIC SYNTHETIC ARTIFACT ' + i))
  const ids = payloads.map(bytes => artifacts.put(bytes)).reverse()
  const snapshotId = references.put(ids)
  return { root, referenceRoot, artifactRoot, artifacts, references, payloads, ids,
    options: { referenceRoot, artifactRoot, network, profile, snapshotId } }
}
function snapshot(root) {
  const result = []
  function walk(relative) {
    const target = path.join(root, relative), info = fs.lstatSync(target)
    if (info.isDirectory()) {
      result.push([relative, 'directory', info.mode, info.mtimeMs])
      for (const name of fs.readdirSync(target).sort()) walk(path.join(relative, name))
    } else result.push([relative, 'file', info.size, info.mode, info.mtimeMs, hash(fs.readFileSync(target))])
  }
  walk('')
  return result
}
function withFs(overrides, operation) {
  const previous = {}
  for (const name of Object.keys(overrides)) { previous[name] = fs[name]; fs[name] = overrides[name] }
  try { return operation() } finally {
    for (const name of Object.keys(previous)) fs[name] = previous[name]
  }
}
function openingFailed(options) {
  let returned = false
  assert.throws(() => { openHistory(options); returned = true }, error => {
    assert.equal(error.code, 'HISTORY_OPEN_FAILED')
    assert.equal(error.message, 'HISTORY_OPEN_FAILED')
    assert.deepEqual(Object.keys(error), ['code'])
    return true
  })
  assert.equal(returned, false)
}

check('real reference reopen enrolls ordered IDs and exposes only read-only metadata operations', 'real modules/filesystem with read/write observation', () => {
  const f = fixture(3), before = snapshot(f.root), opened = []
  const originalOpen = fs.openSync
  let handler
  withFs({ openSync: (target, flags, mode) => {
    opened.push({ target, flags })
    return originalOpen(target, flags, mode)
  } }, () => { handler = openHistory(f.options) })
  assert(opened.length > 0)
  assert(opened.every(row => row.target.startsWith(f.referenceRoot + path.sep)))
  assert(opened.every(row => typeof row.flags === 'number' && (row.flags & 3) === fs.constants.O_RDONLY))
  assert.deepEqual(Reflect.ownKeys(handler), ['ids', 'request', 'close'])
  assert(Object.isFrozen(handler)); assert(Object.isFrozen(handler.ids))
  assert.deepEqual(handler.ids, f.ids)
  assert.throws(() => handler.ids.push('0'.repeat(64)), TypeError)
  assert.throws(() => { handler.request = () => null }, TypeError)
  const requested = [f.ids[2], f.ids[0]], result = JSON.parse(handler.request(wire(requested)))
  assert.deepEqual(result, { version: 1, requestId, ok: true, artifacts: requested.map(id => ({
    id, ciphertextBytes: f.artifacts.get(id).length, state: 'COMMITTED_CIPHERTEXT' })) })
  assert.deepEqual(snapshot(f.root), before)
})

check('empty and maximum enrollment retain the full caller budget without initialization queries', 'real modules/filesystem', () => {
  for (const count of [0, 20]) {
    const f = fixture(count), before = snapshot(f.root), handler = openHistory(f.options)
    assert.deepEqual(handler.ids, f.ids)
    for (let i = 0; i < 20; i++) {
      const result = JSON.parse(handler.request(wire(i === 0 ? f.ids : [])))
      assert.equal(result.ok, true)
      assert.equal(result.artifacts.length, i === 0 ? count : 0)
    }
    assert.deepEqual(JSON.parse(handler.request(wire([]))), denied('LIMIT'))
    const fresh = openHistory(f.options)
    assert.equal(JSON.parse(fresh.request(wire(f.ids))).ok, true)
    assert.deepEqual(snapshot(f.root), before)
  }
})

check('complete option, context, pin and nonoverlap validation precedes IO and getters', 'temporary IO counters; real constructors unchanged', () => {
  const f = fixture(0), base = f.options
  let calls = 0, traps = 0
  const getter = { ...base }
  Object.defineProperty(getter, 'referenceRoot', { get() { traps++; return f.referenceRoot } })
  const symbol = { ...base }; symbol[Symbol('extra')] = true
  const proxy = new Proxy(base, { get() { traps++; throw new Error('PRIVATE_SENTINEL') } })
  const revoked = Proxy.revocable(base, {}); revoked.revoke()
  const invalid = [null, [], proxy, revoked.proxy, getter, symbol, { ...base, extra: true },
    Object.assign(Object.create(null), base), { ...base, profile: 'user' }, { ...base, network: 'mainnet' },
    { ...base, snapshotId: 'A'.repeat(64) }, { ...base, snapshotId: base.snapshotId + '\n' },
    { ...base, snapshotId: new String(base.snapshotId) }, { ...base, snapshotId: null }]
  for (const field of ['referenceRoot', 'artifactRoot']) {
    for (const value of [null, {}, '', '.', 'x'.repeat(4097), '/' + 'é'.repeat(2048), f.root + '\0']) {
      invalid.push({ ...base, [field]: value })
    }
  }
  invalid.push({ ...base, artifactRoot: f.referenceRoot },
    { ...base, artifactRoot: path.join(f.referenceRoot, 'nested') },
    { ...base, referenceRoot: path.join(f.artifactRoot, 'nested') },
    { ...base, artifactRoot: path.join(f.referenceRoot, 'x', '..') })
  if (process.platform === 'win32') {
    invalid.push({ ...base, artifactRoot: f.referenceRoot.toUpperCase() },
      { ...base, artifactRoot: '\\root-relative' }, { ...base, artifactRoot: '\\\\?\\' + f.artifactRoot })
  }
  const overrides = {}
  for (const name of ['lstatSync', 'openSync', 'readdirSync', 'readSync', 'mkdirSync', 'writeFileSync']) {
    const original = fs[name]
    overrides[name] = (...args) => { calls++; return original(...args) }
  }
  withFs(overrides, () => { for (const options of invalid) openingFailed(options) })
  assert.equal(calls, 0); assert.equal(traps, 0)
})

check('missing roots or snapshot and wrong-context/malformed reference records fail opening without mutation', 'real modules/filesystem', () => {
  for (const kind of ['reference-root', 'artifact-root', 'missing-pin', 'network', 'profile', 'malformed', 'extra']) {
    const f = fixture(1), options = { ...f.options }
    const dir = path.join(f.referenceRoot, 'public-reference-v1-' + options.snapshotId)
    if (kind === 'reference-root') options.referenceRoot = path.join(f.root, 'absent-references')
    if (kind === 'artifact-root') options.artifactRoot = path.join(f.root, 'absent-artifacts')
    if (kind === 'missing-pin') options.snapshotId = '0'.repeat(64)
    if (kind === 'network') options.network = 'xec-testnet'
    if (kind === 'profile') options.profile = 'client-a'
    if (kind === 'malformed') fs.writeFileSync(path.join(dir, 'references.json'), '{}')
    if (kind === 'extra') fs.writeFileSync(path.join(dir, 'extra'), 'PUBLIC', { flag: 'wx' })
    const before = snapshot(f.root)
    openingFailed(options)
    assert.deepEqual(snapshot(f.root), before)
  }
})

check('opening sanitizes underlying errors without inspecting original properties', 'first-constructor stat fault injection', () => {
  const f = fixture(0), before = snapshot(f.root)
  let traps = 0
  const thrown = Object.defineProperties({}, {
    code: { get() { traps++; return 'PRIVATE_SENTINEL' } },
    message: { get() { traps++; return 'PRIVATE_SENTINEL' } },
    stack: { get() { traps++; return 'PRIVATE_SENTINEL' } },
  })
  const proxy = new Proxy({}, { get() { traps++; throw new Error('PRIVATE_SENTINEL') } })
  for (const error of [new Error(f.referenceRoot + ' PRIVATE_SENTINEL'), thrown, proxy, null]) {
    withFs({ lstatSync: () => { throw error } }, () => openingFailed(f.options))
  }
  assert.equal(traps, 0)
  assert.deepEqual(snapshot(f.root), before)
})

check('missing and changed artifacts are detected at query time and permanently fault the handler', 'real modules/filesystem; post-fault IO counter', () => {
  for (const kind of ['absent-at-open', 'missing-after-open', 'tampered-after-open']) {
    const f = fixture(2)
    if (kind === 'absent-at-open') {
      f.ids[0] = '0'.repeat(64)
      f.options.snapshotId = f.references.put(f.ids)
    }
    const handler = openHistory(f.options)
    assert.deepEqual(handler.ids, f.ids)
    if (kind !== 'absent-at-open') {
      assert.equal(JSON.parse(handler.request(wire([f.ids[0]]))).ok, true)
      const payload = path.join(f.artifactRoot, f.ids[0], 'payload.bin')
      if (kind === 'missing-after-open') {
        const retained = path.join(f.root, 'retained-original-payload.bin')
        assert.equal(path.dirname(retained), f.root)
        assert(payload.startsWith(f.artifactRoot + path.sep))
        fs.renameSync(payload, retained)
      } else fs.writeFileSync(payload, 'PUBLIC TAMPERED')
    }
    const before = snapshot(f.root)
    assert.deepEqual(JSON.parse(handler.request(wire(f.ids))), denied('UNAVAILABLE', requestId))
    let reads = 0
    const original = fs.lstatSync
    withFs({ lstatSync: (...args) => { reads++; return original(...args) } }, () => {
      assert.deepEqual(JSON.parse(handler.request(wire([f.ids[1]]))), denied('UNAVAILABLE'))
      handler.close()
      assert.deepEqual(JSON.parse(handler.request(wire([]))), denied('CLOSED'))
    })
    assert.equal(reads, 0)
    assert.deepEqual(handler.ids, f.ids)
    assert.deepEqual(snapshot(f.root), before)
  }
})

check('enrollment and context stay captured, invalid calls count, and reference changes do not refresh authority', 'real modules/filesystem with invalid-request IO counter', () => {
  const f = fixture(2), originalOptions = { ...f.options }, handler = openHistory(f.options)
  const unknown = f.artifacts.put(Buffer.from('PUBLIC NOT ENROLLED'))
  f.options.referenceRoot = f.artifactRoot
  f.options.profile = 'client-a'
  f.options.snapshotId = f.references.put([unknown])
  const source = path.join(f.referenceRoot, 'public-reference-v1-' + originalOptions.snapshotId, 'references.json')
  fs.writeFileSync(source, '{}')
  openingFailed(originalOptions)
  let reads = 0
  const original = fs.lstatSync
  withFs({ lstatSync: (...args) => { reads++; return original(...args) } }, () => {
    assert.deepEqual(JSON.parse(handler.request(wire([unknown]))), denied('INVALID_REQUEST'))
    for (let i = 0; i < 18; i++) assert.deepEqual(JSON.parse(handler.request('{}')), denied('INVALID_REQUEST'))
  })
  assert.equal(reads, 0)
  const before = snapshot(f.root)
  assert.equal(JSON.parse(handler.request(wire(f.ids))).ok, true)
  assert.deepEqual(JSON.parse(handler.request(wire([]))), denied('LIMIT'))
  assert.deepEqual(handler.ids, f.ids)
  assert.deepEqual(snapshot(f.root), before)
})

check('close and reentry during real artifact reads suppress late success including budget edge', 'temporary synchronous callbacks around real reads', () => {
  for (const kind of ['close', 'reentry', 'reentry-last']) {
    const f = fixture(1), before = snapshot(f.root), handler = openHistory(f.options)
    if (kind === 'reentry-last') {
      for (let i = 0; i < 19; i++) assert.deepEqual(JSON.parse(handler.request('{}')), denied('INVALID_REQUEST'))
    }
    const original = fs.openSync
    let triggered = false, inner
    const output = withFs({ openSync: (target, flags, mode) => {
      if (!triggered && path.basename(target) === 'payload.bin') {
        triggered = true
        if (kind === 'close') handler.close()
        else inner = JSON.parse(handler.request(wire(f.ids)))
      }
      return original(target, flags, mode)
    } }, () => JSON.parse(handler.request(wire(f.ids))))
    assert.equal(triggered, true)
    assert.deepEqual(output, denied(kind === 'close' ? 'CLOSED' : 'UNAVAILABLE', requestId))
    if (kind !== 'close') assert.deepEqual(inner, denied('UNAVAILABLE'))
    handler.close(); handler.close()
    assert.deepEqual(JSON.parse(handler.request(wire(f.ids))), denied('CLOSED'))
    assert.deepEqual(handler.ids, f.ids)
    assert.deepEqual(snapshot(f.root), before)
  }
})

const failed = rows.filter(row => !row.passed).length
const modules = ['./pinned-artifact-history', './public-reference-store', './artifact-store',
  './committed-metadata-boundary'].map(name => {
  const filename = require.resolve(name)
  return { path: filename, sha256: hash(fs.readFileSync(filename)) }
})
console.log(JSON.stringify({ node: process.version, executable: process.execPath, modules, fixtures,
  tests: rows.length, passed: rows.length - failed, failed, skipped: 0,
  elapsedMs: Math.round(performance.now() - started), rows,
  limits: 'Real three reviewed modules plus facade and retained public Windows filesystem fixtures. Explicit temporary IO spies/faults/callbacks; no privileged links, alias qualification, OS restart, crash/power-loss, private keys/recovery, app/build/GUI/VM/native Signal/network or funds. Opaque public bytes are not proof of encryption. Inventories exclude access times; moved synthetic payload retained within its fixture.' }, null, 2))
process.exitCode = failed ? 1 : 0
