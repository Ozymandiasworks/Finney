'use strict'
// Usage: node experimental/message-artifacts/inspect-committed.test.cjs <fresh-absolute-fixture-root>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { createArtifactStore } = require('./artifact-store')
const storeModulePath = require.resolve('./artifact-store')
const storeSourceSha256 = crypto.createHash('sha256').update(fs.readFileSync(storeModulePath)).digest('hex')
const fixtures = process.argv[2]
if (process.argv.length !== 3 || typeof fixtures !== 'string' || !path.isAbsolute(fixtures)) {
  throw new Error('FRESH_ABSOLUTE_FIXTURE_ROOT_REQUIRED')
}
fs.mkdirSync(fixtures)
const started = performance.now(), rows = []
let number = 0
function budget() { if (performance.now() - started > 90000) throw new Error('COOPERATIVE_TEST_BUDGET') }
function fixture(io = fs) {
  budget()
  const root = path.join(fixtures, 'case-' + (++number))
  fs.mkdirSync(root)
  const context = { root, network: 'xec-regtest', profile: 'client-b' }
  return { root, context, store: createArtifactStore(context, io) }
}
function snapshot(root) {
  const result = []
  function walk(relative) {
    const target = path.join(root, relative), info = fs.lstatSync(target)
    if (info.isDirectory()) {
      result.push([relative, 'directory', info.mode, info.mtimeMs])
      for (const name of fs.readdirSync(target).sort()) walk(path.join(relative, name))
    } else result.push([relative, 'file', info.size, info.mode, info.mtimeMs,
      crypto.createHash('sha256').update(fs.readFileSync(target)).digest('hex')])
  }
  walk('')
  return result
}
function refused(store, ids, root, code) {
  const before = snapshot(root)
  let value = 'NOT_RETURNED'
  assert.throws(() => { value = store.inspectCommitted(ids) }, { code })
  assert.equal(value, 'NOT_RETURNED')
  assert.deepEqual(snapshot(root), before)
}
function check(name, operation) {
  budget()
  try { operation(); rows.push({ name, passed: true }) }
  catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
  budget()
}
check('fresh reopen gives ordered frozen metadata/empty array, with compatible get/put', () => {
  const f = fixture(), a = Buffer.from('PUBLIC SYNTHETIC A'), b = Buffer.from([0, 255, 1, 2])
  const first = f.store.put(a), second = f.store.put(b), fresh = createArtifactStore(f.context)
  const before = snapshot(f.root), result = fresh.inspectCommitted(Object.freeze([second, first]))
  assert.deepEqual(result, [{ id: second, ciphertextBytes: b.length, state: 'COMMITTED_CIPHERTEXT' },
    { id: first, ciphertextBytes: a.length, state: 'COMMITTED_CIPHERTEXT' }])
  assert.equal(Object.isFrozen(result), true)
  for (const row of result) {
    assert.equal(Object.isFrozen(row), true)
    assert.deepEqual(Reflect.ownKeys(row), ['id', 'ciphertextBytes', 'state'])
    assert.throws(() => { row.ciphertextBytes = 0 }, TypeError)
  }
  assert.throws(() => result.push({}), TypeError)
  const empty = fresh.inspectCommitted([])
  assert.deepEqual(empty, []); assert.equal(Object.isFrozen(empty), true)
  assert.deepEqual(snapshot(f.root), before)
  assert.deepEqual(fresh.get(first), a)
  fresh.get(first).fill(0)
  assert.deepEqual(fresh.get(first), a)
  assert.equal(fresh.put(a), first)
  assert.deepEqual(snapshot(f.root), before)
})
check('twenty unique known IDs reopen without payload fields or writes', () => {
  const f = fixture(), inputs = Array.from({ length: 20 }, (_, i) => Buffer.from('PUBLIC ' + i))
  const ids = inputs.map(bytes => f.store.put(bytes)), before = snapshot(f.root)
  const result = createArtifactStore(f.context).inspectCommitted(ids)
  assert.equal(result.length, 20)
  assert.deepEqual(result.map(row => row.id), ids)
  assert.deepEqual(result.map(row => row.ciphertextBytes), inputs.map(bytes => bytes.length))
  assert.equal(result.every(row => Object.isFrozen(row) && Reflect.ownKeys(row).length === 3), true)
  assert.deepEqual(snapshot(f.root), before)
})
check('entire strict input is validated before filesystem reads/getters/proxy traps', () => {
  let calls = 0, getters = 0, traps = 0
  const io = Object.create(fs)
  for (const name of ['lstatSync', 'readdirSync', 'openSync', 'fstatSync', 'readSync', 'closeSync']) {
    io[name] = (...args) => { calls++; return fs[name](...args) }
  }
  const f = fixture(io), id = f.store.put(Buffer.from('PUBLIC VALID PREFIX'))
  const accessor = []
  Object.defineProperty(accessor, '0', { get() { getters++; return id }, configurable: true })
  const extra = [id]; extra.extra = true
  const symbol = [id]; symbol[Symbol('extra')] = true
  const hidden = [id]; Object.defineProperty(hidden, 'extra', { value: true })
  const unusual = [id]; Object.setPrototypeOf(unusual, null)
  class Derived extends Array {}
  const proxy = new Proxy([id], { getPrototypeOf() { traps++; throw new Error('TRAP') } })
  const revoked = Proxy.revocable([id], {}); revoked.revoke()
  const tooMany = Array.from({ length: 21 }, (_, i) => crypto.createHash('sha256').update('PUBLIC ID ' + i).digest('hex'))
  const invalid = [null, {}, 'array', new Uint8Array(1), new Array(1), accessor, extra, symbol,
    hidden, unusual, new Derived(id), proxy, revoked.proxy, tooMany, [id, id], [id, null],
    [id, 'A'.repeat(64)], [id, 'a'.repeat(63)], [id, 'a'.repeat(64) + '\n']]
  const before = snapshot(f.root)
  calls = 0
  for (const ids of invalid) assert.throws(() => f.store.inspectCommitted(ids), { code: 'ARTIFACT_INVALID_IDS' })
  assert.equal(calls, 0); assert.equal(getters, 0); assert.equal(traps, 0)
  assert.deepEqual(f.store.inspectCommitted([]), []); assert.equal(calls, 0)
  assert.deepEqual(snapshot(f.root), before)
})
check('missing record after valid prefix fails without partial return or mutation', () => {
  const f = fixture(), id = f.store.put(Buffer.from('PUBLIC PREFIX'))
  refused(createArtifactStore(f.context), [id, '0'.repeat(64)], f.root, 'ARTIFACT_IO_FAILED')
})
check('partial record is preserved and refuses the complete request', () => {
  const f = fixture(), id = f.store.put(Buffer.from('PUBLIC PREFIX')), partial = '1'.repeat(64)
  fs.mkdirSync(path.join(f.root, partial))
  fs.writeFileSync(path.join(f.root, partial, 'payload.bin'), Buffer.from('PUBLIC PARTIAL'), { flag: 'wx' })
  refused(createArtifactStore(f.context), [id, partial], f.root, 'ARTIFACT_INCOMPLETE')
})
check('payload and completion tampering fail without repair or partial results', () => {
  for (const kind of ['payload', 'receipt']) {
    const f = fixture(), first = f.store.put(Buffer.from('PUBLIC PREFIX ' + kind))
    const bytes = Buffer.from('PUBLIC TARGET ' + kind), target = f.store.put(bytes)
    if (kind === 'payload') {
      const changed = Buffer.from(bytes); changed[0] ^= 255
      fs.writeFileSync(path.join(f.root, target, 'payload.bin'), changed)
    } else {
      const filename = path.join(f.root, target, 'complete.json')
      const receipt = JSON.parse(fs.readFileSync(filename, 'utf8')); receipt.version = 2
      fs.writeFileSync(filename, JSON.stringify(receipt))
    }
    refused(createArtifactStore(f.context), [first, target], f.root, 'ARTIFACT_CONFLICT')
  }
})
check('fresh wrong-network and wrong-profile stores refuse original IDs', () => {
  const f = fixture(), id = f.store.put(Buffer.from('PUBLIC CONTEXT BOUND'))
  for (const context of [{ ...f.context, network: 'xec-testnet' }, { ...f.context, profile: 'client-a' }]) {
    refused(createArtifactStore(context), [id], f.root, 'ARTIFACT_CONFLICT')
  }
})
check('existing short-read guard refuses without mutation or partial results', () => {
  const f = fixture(), id = f.store.put(Buffer.from('PUBLIC SHORT READ')), io = Object.create(fs)
  io.readSync = () => 0
  refused(createArtifactStore(f.context, io), [id], f.root, 'ARTIFACT_INCOMPLETE')
})
const failed = rows.filter(row => !row.passed).length
console.log(JSON.stringify({ node: process.version, executable: process.execPath,
  artifactStore: { path: storeModulePath, sha256: storeSourceSha256 }, fixtures,
  tests: rows.length, passed: rows.length - failed, failed, skipped: 0,
  elapsedMs: Math.round(performance.now() - started), rows,
  limits: 'Retained synthetic public Buffer fixtures; fresh objects, not OS restart. No Signal/child/app/GUI/VM/build, atomic batch snapshot, hard-I/O deadline or Windows crash-durability proof. Inventories exclude read-access timestamps.' }, null, 2))
process.exitCode = failed ? 1 : 0
