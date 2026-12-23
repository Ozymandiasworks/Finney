'use strict'
// Usage: node experimental/message-artifacts/committed-metadata-boundary.test.cjs <fresh-absolute-fixture-root>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { createArtifactStore } = require('./artifact-store')
const { createCommittedMetadataBoundary: boundary, MAX_REQUEST_BYTES, MAX_RESPONSE_BYTES,
  MAX_REQUESTS, MAX_IDS } = require('./committed-metadata-boundary')

const fixtures = process.argv[2]
if (process.argv.length !== 3 || !path.isAbsolute(fixtures)) throw new Error('FRESH_ABSOLUTE_ROOT_REQUIRED')
fs.mkdirSync(fixtures)
const started = performance.now(), rows = []
const requestId = 'a'.repeat(32), otherId = 'b'.repeat(32)
const publicId = '1'.repeat(64), unknownId = '2'.repeat(64)
let serial = 0
const wire = (ids, correlation = requestId) => JSON.stringify({ version: 1, requestId: correlation, ids })
const metadata = ids => ids.map(id => ({ id, ciphertextBytes: 7, state: 'COMMITTED_CIPHERTEXT' }))
const denied = (code, correlation = null) => ({ version: 1, requestId: correlation, ok: false, code })
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
function budget() { if (performance.now() - started > 90000) throw new Error('COOPERATIVE_TEST_BUDGET') }
function check(name, operation) {
  budget()
  try { operation(); rows.push({ name, passed: true }) }
  catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
  budget()
}
function fixture() {
  const root = path.join(fixtures, 'case-' + (++serial))
  fs.mkdirSync(root)
  return { root, store: createArtifactStore({ root, network: 'xec-regtest', profile: 'client-b' }) }
}
function snapshot(root) {
  const result = []
  function walk(relative) {
    const target = path.join(root, relative), info = fs.lstatSync(target)
    if (info.isDirectory()) {
      result.push([relative, 'directory', info.mode, info.mtimeMs])
      for (const name of fs.readdirSync(target).sort()) walk(path.join(relative, name))
    } else result.push([relative, 'file', info.size, info.mode, info.mtimeMs,
      digest(fs.readFileSync(target))])
  }
  walk('')
  return result
}

check('construction rejects invalid capabilities and ID lists without invoking accessors', () => {
  let calls = 0, traps = 0
  const cap = () => { calls++; return [] }
  const getter = []
  Object.defineProperty(getter, '0', { get() { traps++; return publicId } })
  const extra = [publicId]; extra.extra = true
  const symbolic = [publicId]; symbolic[Symbol('extra')] = true
  const proxy = new Proxy([publicId], { get() { traps++; throw new Error('PRIVATE_SENTINEL') } })
  const revoked = Proxy.revocable([], {}); revoked.revoke()
  for (const list of [null, {}, new Array(1), getter, extra, symbolic, proxy, revoked.proxy,
    [publicId, publicId], [unknownId.toUpperCase().replace(/2/g, 'A')], Array(21).fill(publicId)]) {
    assert.throws(() => boundary(cap, list), { message: 'METADATA_INVALID_CAPABILITY' })
  }
  for (const value of [null, {}, new Proxy(cap, {})]) {
    assert.throws(() => boundary(value, []), { message: 'METADATA_INVALID_CAPABILITY' })
  }
  assert.equal(calls, 0); assert.equal(traps, 0)
})

check('real store returns exact ordered bounded metadata and empty response without mutation', () => {
  const f = fixture(), a = Buffer.from('PUBLIC A'), b = Buffer.from('PUBLIC SECOND')
  const first = f.store.put(a), second = f.store.put(b), before = snapshot(f.root)
  const handler = boundary(f.store.inspectCommitted, [first, second])
  const response = handler.request(wire([second, first]))
  assert.equal(typeof response, 'string')
  assert.deepEqual(JSON.parse(response), { version: 1, requestId, ok: true, artifacts: [
    { id: second, ciphertextBytes: b.length, state: 'COMMITTED_CIPHERTEXT' },
    { id: first, ciphertextBytes: a.length, state: 'COMMITTED_CIPHERTEXT' }] })
  assert.deepEqual(JSON.parse(handler.request(wire([], otherId))),
    { version: 1, requestId: otherId, ok: true, artifacts: [] })
  assert.deepEqual(snapshot(f.root), before)
  assert.deepEqual(Reflect.ownKeys(handler), ['request', 'close'])
  assert.equal(Object.isFrozen(handler), true)
})

check('twenty known records fit request and response bounds with real store verification', () => {
  const f = fixture(), ids = Array.from({ length: MAX_IDS }, (_, i) => f.store.put(Buffer.from('PUBLIC ' + i)))
  const handler = boundary(f.store.inspectCommitted, ids), text = wire(ids)
  assert(text.length <= MAX_REQUEST_BYTES)
  const response = handler.request(text)
  assert(Buffer.byteLength(response) <= MAX_RESPONSE_BYTES)
  assert.deepEqual(JSON.parse(response).artifacts.map(row => row.id), ids)
})

check('bad, oversized, noncanonical and unknown requests make no capability call', () => {
  let traps = 0
  const proxy = new Proxy({}, { get() { traps++; throw new Error('PRIVATE_SENTINEL') } })
  const valid = wire([publicId])
  const invalid = [null, {}, proxy, new String(valid), '', '{', 'null', '[]',
    ' '.repeat(MAX_REQUEST_BYTES + 1), 'é'.repeat(MAX_REQUEST_BYTES),
    valid + '\n', valid.replace(':1,', ':1.0,'), valid.replace(':1,', ':2,'),
    valid.replace('"version":1,', '"version":1,"version":1,'),
    JSON.stringify({ requestId, version: 1, ids: [publicId] }),
    JSON.stringify({ version: 1, requestId, ids: [publicId], path: 'PRIVATE_SENTINEL' }),
    JSON.stringify({ version: 1, requestId, ids: [publicId], network: 'xec-testnet' }),
    JSON.stringify({ version: 1, requestId, ids: [publicId], profile: 'client-a' }),
    wire([publicId, unknownId]), wire([publicId, publicId]), wire(Array(21).fill(publicId)),
    wire([null]), wire([{}]), wire([publicId + '\n']), wire([publicId], 'A'.repeat(32)),
    wire([publicId], requestId + '\n'), wire([publicId]).replace('aaaaaaaa', '\\u0061aaaaaaa')]
  for (const text of invalid) {
    let calls = 0
    const handler = boundary(ids => { calls++; return metadata(ids) }, [publicId])
    assert.deepEqual(JSON.parse(handler.request(text)), denied('INVALID_REQUEST'))
    assert.equal(calls, 0)
    assert.equal(JSON.parse(handler.request(valid)).ok, true)
    assert.equal(calls, 1)
  }
  assert.equal(traps, 0)
})

check('invalid calls consume the finite lifetime budget and exhaustion does not read', () => {
  let calls = 0
  const handler = boundary(ids => { calls++; return metadata(ids) }, [publicId])
  for (let i = 0; i < MAX_REQUESTS - 1; i++) {
    assert.deepEqual(JSON.parse(handler.request('{}')), denied('INVALID_REQUEST'))
  }
  assert.equal(JSON.parse(handler.request(wire([publicId]))).ok, true)
  assert.equal(calls, 1)
  assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('LIMIT'))
  assert.deepEqual(JSON.parse(handler.request(null)), denied('LIMIT'))
  assert.equal(calls, 1)
  handler.close()
  assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('CLOSED'))
})

check('close is permanent and suppresses an otherwise valid in-flight result', () => {
  let calls = 0
  const closed = boundary(() => { calls++; return [] }, [])
  assert.equal(closed.close(), undefined); closed.close()
  assert.deepEqual(JSON.parse(closed.request(wire([]))), denied('CLOSED'))
  let handler
  handler = boundary(ids => { calls++; handler.close(); return metadata(ids) }, [publicId])
  assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('CLOSED', requestId))
  assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('CLOSED'))
  assert.equal(calls, 1)
})

check('real missing, partial and tampered records refuse whole requests and retain evidence', () => {
  for (const kind of ['missing', 'partial', 'tampered']) {
    const f = fixture(), first = f.store.put(Buffer.from('PUBLIC PREFIX'))
    let target = unknownId
    if (kind === 'partial') {
      fs.mkdirSync(path.join(f.root, target))
      fs.writeFileSync(path.join(f.root, target, 'payload.bin'), 'PUBLIC PARTIAL', { flag: 'wx' })
    }
    if (kind === 'tampered') {
      target = f.store.put(Buffer.from('PUBLIC ORIGINAL'))
      fs.writeFileSync(path.join(f.root, target, 'payload.bin'), 'PUBLIC MODIFIED')
    }
    let calls = 0
    const handler = boundary(ids => { calls++; return f.store.inspectCommitted(ids) }, [first, target])
    const before = snapshot(f.root)
    assert.deepEqual(JSON.parse(handler.request(wire([first, target]))), denied('UNAVAILABLE', requestId))
    assert.deepEqual(JSON.parse(handler.request(wire([first]))), denied('UNAVAILABLE'))
    assert.equal(calls, 1)
    assert.deepEqual(snapshot(f.root), before)
  }
})

check('all thrown values are sanitized without reading error properties and latch fault', () => {
  let accesses = 0
  const error = Object.defineProperty({}, 'code', { get() { accesses++; return 'PRIVATE_SENTINEL' } })
  const proxy = new Proxy({}, { get() { accesses++; throw new Error('PRIVATE_SENTINEL') } })
  for (const thrown of [new Error('PRIVATE_SENTINEL'), 'PRIVATE_SENTINEL', null, error, proxy]) {
    let calls = 0
    const handler = boundary(() => { calls++; throw thrown }, [publicId])
    const output = handler.request(wire([publicId]))
    assert.deepEqual(JSON.parse(output), denied('UNAVAILABLE', requestId))
    assert(!output.includes('PRIVATE_SENTINEL'))
    assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('UNAVAILABLE'))
    assert.equal(calls, 1)
  }
  assert.equal(accesses, 0)
})

check('malformed capability outputs never leak fields or invoke getters/proxy traps', () => {
  let accesses = 0
  const good = () => metadata([publicId])[0]
  const getter = good()
  Object.defineProperty(getter, 'id', { get() { accesses++; return publicId } })
  const arrayGetter = []
  Object.defineProperty(arrayGetter, '0', { get() { accesses++; return good() } })
  const proxy = new Proxy([good()], { get() { accesses++; throw new Error('PRIVATE_SENTINEL') } })
  const revoked = Proxy.revocable([], {}); revoked.revoke()
  const extra = [good()]; extra.extra = 'PRIVATE_SENTINEL'
  const symbol = good(); symbol[Symbol('secret')] = 'PRIVATE_SENTINEL'
  const rowProxy = new Proxy(good(), { ownKeys() { accesses++; throw new Error('PRIVATE_SENTINEL') } })
  const bad = [null, {}, Promise.resolve([]), [], new Array(1), arrayGetter, proxy, revoked.proxy,
    extra, [getter], [rowProxy], [symbol], [Object.assign(Object.create(null), good())],
    [{ ...good(), payload: 'PRIVATE_SENTINEL' }], [{ ...good(), id: unknownId }],
    [{ ...good(), state: 'DELIVERED' }], [good(), good()],
    ...[0, -1, 0.5, NaN, Infinity, 1048577, '7'].map(ciphertextBytes => [{ ...good(), ciphertextBytes }])]
  for (const value of bad) {
    let calls = 0
    const handler = boundary(() => { calls++; return value }, [publicId])
    const response = handler.request(wire([publicId]))
    assert.deepEqual(JSON.parse(response), denied('UNAVAILABLE', requestId))
    assert(!response.includes('PRIVATE_SENTINEL'))
    assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('UNAVAILABLE'))
    assert.equal(calls, 1)
  }
  assert.equal(accesses, 0)
})

check('validated metadata is copied into a primitive response and ordering is enforced', () => {
  const rows = metadata([publicId])
  const handler = boundary(() => rows, [publicId])
  const output = handler.request(wire([publicId]))
  rows[0].ciphertextBytes = 99
  assert.equal(JSON.parse(output).artifacts[0].ciphertextBytes, 7)
  assert.equal(JSON.parse(handler.request(wire([publicId]))).artifacts[0].ciphertextBytes, 99)
  const reversed = boundary(ids => metadata(ids.slice().reverse()), [publicId, unknownId])
  assert.deepEqual(JSON.parse(reversed.request(wire([publicId, unknownId]))), denied('UNAVAILABLE', requestId))
})

check('reentrant requests latch fault and suppress the outer result even at the budget edge', () => {
  for (const exhausted of [false, true]) {
    let calls = 0, handler, inner
    handler = boundary(ids => { calls++; inner = handler.request(wire(ids)); return metadata(ids) }, [publicId])
    if (exhausted) for (let i = 0; i < MAX_REQUESTS - 1; i++) handler.request('{}')
    assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('UNAVAILABLE', requestId))
    assert.deepEqual(JSON.parse(inner), denied('UNAVAILABLE'))
    assert.deepEqual(JSON.parse(handler.request(wire([publicId]))), denied('UNAVAILABLE'))
    assert.equal(calls, 1)
  }
})

check('repeated correlation revalidates real bytes rather than returning cached metadata', () => {
  const f = fixture(), id = f.store.put(Buffer.from('PUBLIC ORIGINAL'))
  const handler = boundary(f.store.inspectCommitted, [id]), text = wire([id])
  assert.equal(JSON.parse(handler.request(text)).ok, true)
  fs.writeFileSync(path.join(f.root, id, 'payload.bin'), 'PUBLIC MODIFIED')
  const before = snapshot(f.root)
  assert.deepEqual(JSON.parse(handler.request(text)), denied('UNAVAILABLE', requestId))
  assert.deepEqual(snapshot(f.root), before)
})

check('construction snapshots known IDs and capability; request ID arrays cannot be mutated', () => {
  let calls = 0
  let cap = ids => { calls++; assert(Object.isFrozen(ids)); return metadata(ids) }
  const known = [publicId], handler = boundary(cap, known)
  known[0] = unknownId; cap = () => { throw new Error('WRONG_CAPABILITY') }
  assert.deepEqual(JSON.parse(handler.request(wire([unknownId]))), denied('INVALID_REQUEST'))
  assert.equal(calls, 0)
  assert.equal(JSON.parse(handler.request(wire([publicId]))).ok, true)
  assert.equal(calls, 1)
  const empty = boundary(() => [], Object.freeze([]))
  assert.equal(JSON.parse(empty.request(wire([]))).ok, true)
})

const failed = rows.filter(row => !row.passed).length
const modules = ['./committed-metadata-boundary', './artifact-store'].map(name => {
  const filename = require.resolve(name)
  return { path: filename, sha256: digest(fs.readFileSync(filename)) }
})
console.log(JSON.stringify({ node: process.version, executable: process.execPath, modules, fixtures,
  tests: rows.length, passed: rows.length - failed, failed, skipped: 0,
  elapsedMs: Math.round(performance.now() - started), rows,
  limits: 'Fresh synthetic public fixtures retained. Real store for positive/corruption/revalidation groups; doubles for boundary and lifecycle faults. No IPC/app/GUI/VM/native Signal/network/keys. Cooperative90s only; no hard IO/OS restart/atomic snapshot/crash/erasure proof. Inventories exclude access times.' }, null, 2))
process.exitCode = failed ? 1 : 0
