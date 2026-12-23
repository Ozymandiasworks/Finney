'use strict'
// Usage: node experimental/message-artifacts/public-reference-store.test.cjs <fresh-absolute-fixture-root>
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { performance } = require('node:perf_hooks')
const { createPublicReferenceStore: createStore } = require('./public-reference-store')

const fixtures = process.argv[2]
if (process.argv.length !== 3 || typeof fixtures !== 'string' || !path.isAbsolute(fixtures)) {
  throw new Error('FRESH_ABSOLUTE_FIXTURE_ROOT_REQUIRED')
}
fs.mkdirSync(fixtures)
const started = performance.now(), rows = []
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const ids = Array.from({ length: 20 }, (_, i) => hash('PUBLIC REFERENCE ' + i))
let serial = 0
function budget() { if (performance.now() - started > 90000) throw new Error('COOPERATIVE_TEST_BUDGET') }
function check(name, kind, operation) {
  budget()
  try { operation(); rows.push({ name, kind, passed: true }) }
  catch (error) { rows.push({ name, kind, passed: false, error: String(error.stack || error) }) }
  budget()
}
function fixture() {
  const root = path.join(fixtures, 'case-' + (++serial))
  fs.mkdirSync(root)
  const context = { root, network: 'xec-regtest', profile: 'client-b' }
  return { root, context, store: createStore(context) }
}
function record(context, values) {
  return Buffer.from(JSON.stringify({ version: 1, purpose: 'public-artifact-reference-snapshot',
    network: context.network, profile: context.profile, ids: values }))
}
function expectedId(context, values) {
  return hash(Buffer.concat([Buffer.from('finney-public-artifact-reference-snapshot-v1\0' +
    context.network + '\0' + context.profile + '\0'), record(context, values)]))
}
function directory(f, id) { return path.join(f.root, 'public-reference-v1-' + id) }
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
function refused(operation, code) {
  let returned = false
  assert.throws(() => { operation(); returned = true }, error => {
    assert.equal(error.code, code)
    assert.equal(error.message, code)
    assert(!error.message.includes('PRIVATE_SENTINEL'))
    return true
  })
  assert.equal(returned, false)
}
function preserved(f, operation, code) {
  const before = snapshot(f.root)
  refused(operation, code)
  assert.deepEqual(snapshot(f.root), before)
}
function stat(info, changes) { return Object.assign(Object.create(Object.getPrototypeOf(info)), info, changes) }
function trackedIo() {
  const io = Object.create(fs), open = new Map()
  io.openSync = (target, flags, mode) => {
    const fd = fs.openSync(target, flags, mode)
    open.set(fd, { target, flags, stats: 0 })
    return fd
  }
  io.closeSync = fd => { fs.closeSync(fd); open.delete(fd) }
  return { io, open }
}
function injected(code = 'ENOSPC') { const e = new Error('PRIVATE_SENTINEL'); e.code = code; return e }

check('ordered, empty and maximum snapshots reopen as frozen public IDs', 'real filesystem', () => {
  const f = fixture()
  for (const values of [[], [ids[1], ids[0]], ids]) {
    const id = f.store.put(values), before = snapshot(f.root)
    assert.equal(id, expectedId(f.context, values))
    assert.deepEqual(fs.readFileSync(path.join(directory(f, id), 'references.json')), record(f.context, values))
    const reopened = createStore(f.context).get(id)
    assert.deepEqual(reopened, values)
    assert(Object.isFrozen(reopened))
    assert.throws(() => reopened.push(ids[0]), TypeError)
    assert.deepEqual(snapshot(f.root), before)
  }
  assert(Object.isFrozen(f.store))
  assert.deepEqual(Reflect.ownKeys(f.store), ['put', 'get'])
})

check('identical complete snapshots are deterministic and never rewritten', 'real filesystem plus write counters', () => {
  const f = fixture(), input = [ids[0], ids[1]], id = f.store.put(input)
  const before = snapshot(f.root), io = Object.create(fs)
  let writes = 0
  for (const name of ['writeFileSync', 'fsyncSync']) io[name] = () => { writes++; throw injected() }
  const store = createStore(f.context, io)
  assert.equal(store.put(input), id)
  input[0] = ids[2]
  assert.deepEqual(store.get(id), [ids[0], ids[1]])
  assert.equal(writes, 0)
  assert.deepEqual(snapshot(f.root), before)
})

check('network, profile, order and plaintext namespace are separated', 'real filesystem', () => {
  const f = fixture(), values = [ids[0], ids[1]], original = f.store.put(values)
  const distinct = new Set([original, f.store.put(values.slice().reverse())])
  for (const context of [{ ...f.context, network: 'xec-testnet' }, { ...f.context, profile: 'client-a' }]) {
    const store = createStore(context)
    preserved(f, () => store.get(original), 'REFERENCE_CONFLICT')
    const id = store.put(values)
    assert.equal(id, expectedId(context, values)); distinct.add(id)
    assert.deepEqual(createStore(context).get(id), values)
  }
  assert.equal(distinct.size, 4)
  for (const name of fs.readdirSync(f.root)) {
    assert(/^public-reference-v1-[0-9a-f]{64}$/.test(name))
    assert.deepEqual(fs.readdirSync(path.join(f.root, name)).sort(),
      ['committed', 'complete.json', 'references.json'])
  }
})

check('invalid complete inputs and contexts refuse before IO or accessor execution', 'IO counters and hostile data objects', () => {
  const f = fixture(), io = Object.create(fs)
  let calls = 0, traps = 0
  for (const name of ['lstatSync', 'readdirSync', 'mkdirSync', 'openSync', 'fstatSync',
    'readSync', 'writeFileSync', 'fsyncSync', 'closeSync']) {
    io[name] = (...args) => { calls++; return fs[name](...args) }
  }
  io.realpathSync = { native: (...args) => { calls++; return fs.realpathSync.native(...args) } }
  const store = createStore(f.context, io)
  const getter = []
  Object.defineProperty(getter, '0', { get() { traps++; return ids[0] } })
  const extra = [ids[0]]; extra.extra = true
  const symbol = [ids[0]]; symbol[Symbol('extra')] = true
  const unusual = [ids[0]]; Object.setPrototypeOf(unusual, null)
  const proxy = new Proxy([], { get() { traps++; throw injected() } })
  const revoked = Proxy.revocable([], {}); revoked.revoke()
  calls = 0
  for (const input of [null, {}, 'ids', new Array(1), getter, extra, symbol, unusual, proxy,
    revoked.proxy, ids.concat(ids[0]), [ids[0], ids[0]], [ids[0], null], ['A'.repeat(64)],
    [ids[0] + '\n'], [ids[0], '../path']]) refused(() => store.put(input), 'REFERENCE_INVALID_IDS')
  for (const input of [null, {}, proxy, '', '../path', ids[0] + '\n', 'A'.repeat(64)]) {
    refused(() => store.get(input), 'REFERENCE_INVALID_ID')
  }
  const optionsGetter = { ...f.context }
  Object.defineProperty(optionsGetter, 'root', { get() { traps++; return f.root } })
  for (const context of [null, proxy, optionsGetter, { ...f.context, root: '.' },
    { ...f.context, network: 'mainnet' }, { ...f.context, profile: 'user' }, { ...f.context, extra: true }]) {
    refused(() => createStore(context, io), 'REFERENCE_INVALID_CONTEXT')
  }
  assert.equal(calls, 0); assert.equal(traps, 0)
})

check('missing, partial, extra and nonempty-marker records are preserved and refused', 'real filesystem', () => {
  for (const kind of ['missing', 'partial', 'extra', 'marker']) {
    const f = fixture(), values = [ids[0]], id = expectedId(f.context, values), dir = directory(f, id)
    if (kind === 'partial') {
      fs.mkdirSync(dir)
      fs.writeFileSync(path.join(dir, 'references.json'), record(f.context, values), { flag: 'wx' })
    }
    if (kind === 'extra' || kind === 'marker') {
      assert.equal(f.store.put(values), id)
      fs.writeFileSync(path.join(dir, kind === 'extra' ? 'extra' : 'committed/extra'), 'PUBLIC', { flag: 'wx' })
    }
    const code = kind === 'missing' ? 'REFERENCE_IO_FAILED' :
      kind === 'marker' ? 'REFERENCE_CONFLICT' : 'REFERENCE_INCOMPLETE'
    preserved(f, () => f.store.get(id), code)
    if (kind !== 'missing') preserved(f, () => f.store.put(values), code)
  }
})

check('size, schema, canonical, context, ID hash and receipt corruption refuse', 'real filesystem', () => {
  const cases = ['empty', 'oversize', 'newline', 'version', 'purpose', 'context', 'extra',
    'duplicate', 'changed-id', 'invalid-utf8', 'receipt-empty', 'receipt-oversize', 'receipt-change']
  for (const kind of cases) {
    const f = fixture(), values = [ids[0]], id = f.store.put(values), dir = directory(f, id)
    let bytes = record(f.context, values), filename = 'references.json'
    if (kind === 'empty') bytes = Buffer.alloc(0)
    if (kind === 'oversize') bytes = Buffer.alloc(2049, 32)
    if (kind === 'newline') bytes = Buffer.concat([bytes, Buffer.from('\n')])
    if (kind === 'invalid-utf8') bytes[0] = 255
    if (['version', 'purpose', 'context', 'extra', 'duplicate', 'changed-id'].includes(kind)) {
      const object = JSON.parse(bytes)
      if (kind === 'version') object.version = 2
      if (kind === 'purpose') object.purpose = 'encrypted-message-artifact'
      if (kind === 'context') object.profile = 'client-a'
      if (kind === 'extra') object.extra = true
      if (kind === 'duplicate') object.ids.push(ids[0])
      if (kind === 'changed-id') object.ids[0] = ids[1]
      bytes = Buffer.from(JSON.stringify(object))
    }
    if (kind.startsWith('receipt-')) {
      filename = 'complete.json'
      bytes = kind === 'receipt-empty' ? Buffer.alloc(0) :
        kind === 'receipt-oversize' ? Buffer.alloc(513, 32) : Buffer.from('{}')
    }
    fs.writeFileSync(path.join(dir, filename), bytes)
    const code = ['empty', 'oversize', 'receipt-empty', 'receipt-oversize'].includes(kind)
      ? 'REFERENCE_INVALID_LENGTH' : 'REFERENCE_CONFLICT'
    preserved(f, () => createStore(f.context).get(id), code)
    preserved(f, () => f.store.put(values), code)
  }
})

check('root, parent link, canonical-path and root-identity guards refuse', 'simulated stat/path faults over real roots', () => {
  for (const kind of ['root-link', 'parent-link', 'type', 'zero', 'canonical', 'replacement']) {
    const f = fixture(), io = Object.create(fs)
    let active = kind !== 'replacement'
    io.lstatSync = (target, options) => {
      const info = fs.lstatSync(target, options)
      const selected = path.resolve(target) === (kind === 'parent-link' ? path.dirname(f.root) : f.root)
      if (!active || !selected) return info
      if (kind.includes('link')) return stat(info, { isSymbolicLink: () => true })
      if (kind === 'type') return stat(info, { isDirectory: () => false })
      if (kind === 'zero') return stat(info, { ino: 0n })
      if (kind === 'replacement') return stat(info, { ino: info.ino + 1n })
      return info
    }
    io.realpathSync = { native: target => kind === 'canonical' && path.resolve(target) === f.root
      ? f.root + '-other' : fs.realpathSync.native(target) }
    if (kind === 'replacement') {
      const store = createStore(f.context, io); active = true
      preserved(f, () => store.put([ids[0]]), 'REFERENCE_ROOT_CHANGED')
    } else preserved(f, () => createStore(f.context, io), 'REFERENCE_UNSAFE_PATH')
  }
})

check('file links, types, identities and before/open/after lengths are guarded', 'simulated stat faults over real committed files', () => {
  for (const kind of ['link', 'hardlink', 'type', 'zero', 'opened-id', 'opened-size',
    'after-id', 'after-size', 'final-id', 'final-size']) {
    const f = fixture(), id = f.store.put([ids[0]]), target = path.join(directory(f, id), 'references.json')
    const { io, open } = trackedIo()
    let pathReads = 0
    io.lstatSync = (name, options) => {
      const info = fs.lstatSync(name, options)
      if (name !== target) return info
      pathReads++
      if (kind === 'link') return stat(info, { isSymbolicLink: () => true })
      if (kind === 'hardlink') return stat(info, { nlink: 2n })
      if (kind === 'type') return stat(info, { isFile: () => false })
      if (kind === 'zero') return stat(info, { ino: 0n })
      if (pathReads === 2 && kind === 'final-id') return stat(info, { ino: info.ino + 1n })
      if (pathReads === 2 && kind === 'final-size') return stat(info, { size: info.size + 1n })
      return info
    }
    io.fstatSync = (fd, options) => {
      const info = fs.fstatSync(fd, options), entry = open.get(fd)
      if (entry.target !== target) return info
      entry.stats++
      if ((kind.startsWith('opened-') && entry.stats === 1) ||
          (kind.startsWith('after-') && entry.stats === 2)) {
        return stat(info, kind.endsWith('-id') ? { ino: info.ino + 1n } : { size: info.size + 1n })
      }
      return info
    }
    preserved(f, () => createStore(f.context, io).get(id),
      ['link', 'hardlink', 'type', 'zero'].includes(kind) ? 'REFERENCE_UNSAFE_PATH' : 'REFERENCE_FILE_CHANGED')
    assert.equal(open.size, 0)
  }
})

check('short reads, malformed read counts and raw failures never return data or leak errors', 'IO doubles over real files', () => {
  for (const kind of ['short', 'fraction', 'overrun', 'throw', 'proxy', 'close', 'chunks']) {
    const f = fixture(), id = f.store.put([ids[0]]), { io, open } = trackedIo()
    let reads = 0, traps = 0
    const proxy = new Proxy({}, { get() { traps++; throw injected() } })
    io.readSync = (fd, buffer, offset, length, position) => {
      reads++
      if (kind === 'short' && reads > 1) return 0
      if (kind === 'fraction') return 0.5
      if (kind === 'overrun') return length + 1
      if (kind === 'throw') throw injected()
      if (kind === 'proxy') throw proxy
      return fs.readSync(fd, buffer, offset, Math.min(length, 1), position)
    }
    if (kind === 'close') io.closeSync = fd => { fs.closeSync(fd); open.delete(fd); throw injected() }
    const store = createStore(f.context, io), before = snapshot(f.root)
    if (kind === 'chunks') assert.deepEqual(store.get(id), [ids[0]])
    else refused(() => store.get(id), ['short', 'fraction', 'overrun'].includes(kind)
      ? 'REFERENCE_INCOMPLETE' : 'REFERENCE_IO_FAILED')
    assert.equal(open.size, 0); assert.equal(traps, 0)
    assert.deepEqual(snapshot(f.root), before)
  }
})

check('write and commit-boundary faults retain partial evidence without retry or repair', 'simulated write failures on real synthetic files', () => {
  for (const kind of ['mkdir-after', 'open', 'partial-write', 'first-sync', 'receipt-open',
    'second-sync', 'marker', 'post-marker']) {
    const f = fixture(), values = [ids[0]], id = expectedId(f.context, values), dir = directory(f, id)
    const { io, open } = trackedIo(), writes = [], syncs = []
    let markerCreated = false
    io.mkdirSync = (target, options) => {
      if (kind === 'marker' && path.basename(target) === 'committed') throw injected()
      fs.mkdirSync(target, options)
      if (target === dir && kind === 'mkdir-after') throw injected()
      if (path.basename(target) === 'committed') markerCreated = true
    }
    const originalOpen = io.openSync
    io.openSync = (target, flags, mode) => {
      if (flags === 'wx' && (kind === 'open' ||
          (kind === 'receipt-open' && path.basename(target) === 'complete.json'))) throw injected()
      return originalOpen(target, flags, mode)
    }
    io.writeFileSync = (fd, bytes) => {
      writes.push(open.get(fd).target)
      if (kind === 'partial-write') { fs.writeSync(fd, bytes, 0, 1, 0); throw injected() }
      fs.writeFileSync(fd, bytes)
    }
    io.fsyncSync = fd => {
      syncs.push(open.get(fd).target)
      if ((kind === 'first-sync' && syncs.length === 1) ||
          (kind === 'second-sync' && syncs.length === 2)) throw injected()
      fs.fsyncSync(fd)
    }
    io.lstatSync = (target, options) => {
      const info = fs.lstatSync(target, options)
      return kind === 'post-marker' && markerCreated && target === dir
        ? stat(info, { ino: info.ino + 1n }) : info
    }
    refused(() => createStore(f.context, io).put(values),
      kind === 'post-marker' ? 'REFERENCE_DIRECTORY_CHANGED' : 'REFERENCE_IO_FAILED')
    assert.equal(open.size, 0)
    assert.equal(new Set(writes).size, writes.length)
    assert.equal(new Set(syncs).size, syncs.length)
    assert(fs.existsSync(dir))
    assert.equal(fs.existsSync(path.join(dir, 'committed')), kind === 'post-marker')
    if (kind === 'partial-write') assert.equal(fs.statSync(path.join(dir, 'references.json')).size, 1)
    if (kind === 'post-marker') assert.deepEqual(createStore(f.context).get(id), values)
  }
})

check('exclusive create, created/written identities and close failures refuse', 'simulated write stat and collision faults', () => {
  for (const kind of ['created-link', 'created-zero', 'created-type', 'created-size',
    'written-id', 'written-size', 'close', 'collision']) {
    const f = fixture(), values = [ids[0]], id = expectedId(f.context, values), dir = directory(f, id)
    const { io, open } = trackedIo()
    if (kind === 'collision') {
      const original = io.openSync
      io.openSync = (target, flags, mode) => {
        if (flags === 'wx') fs.writeFileSync(target, 'PUBLIC COLLISION', { flag: 'wx' })
        return original(target, flags, mode)
      }
    }
    io.fstatSync = (fd, options) => {
      const info = fs.fstatSync(fd, options), entry = open.get(fd)
      entry.stats++
      if (entry.stats === 1) {
        if (kind === 'created-link') return stat(info, { nlink: 2n })
        if (kind === 'created-zero') return stat(info, { ino: 0n })
        if (kind === 'created-type') return stat(info, { isFile: () => false })
        if (kind === 'created-size') return stat(info, { size: 1n })
      }
      if (entry.stats === 2 && kind === 'written-id') return stat(info, { ino: info.ino + 1n })
      if (entry.stats === 2 && kind === 'written-size') return stat(info, { size: info.size + 1n })
      return info
    }
    if (kind === 'close') io.closeSync = fd => { fs.closeSync(fd); open.delete(fd); throw injected() }
    refused(() => createStore(f.context, io).put(values), kind.startsWith('created-')
      ? 'REFERENCE_UNSAFE_PATH' : kind.startsWith('written-') ? 'REFERENCE_FILE_CHANGED' : 'REFERENCE_IO_FAILED')
    assert.equal(open.size, 0)
    assert(fs.existsSync(path.join(dir, 'references.json')))
    assert(!fs.existsSync(path.join(dir, 'committed')))
    if (kind === 'collision') assert.equal(fs.readFileSync(path.join(dir, 'references.json'), 'utf8'), 'PUBLIC COLLISION')
  }
})

check('directory, marker and final-entry replacement observations fail closed', 'simulated sequential race observations', () => {
  for (const kind of ['directory', 'marker', 'entries']) {
    const f = fixture(), id = f.store.put([ids[0]]), dir = directory(f, id), marker = path.join(dir, 'committed')
    const io = Object.create(fs)
    let directoryReads = 0, markerReads = 0, entryReads = 0
    io.lstatSync = (target, options) => {
      const info = fs.lstatSync(target, options)
      if (target === dir && ++directoryReads === 2 && kind === 'directory') return stat(info, { ino: info.ino + 1n })
      if (target === marker && ++markerReads === 2 && kind === 'marker') return stat(info, { ino: info.ino + 1n })
      return info
    }
    io.readdirSync = target => {
      const entries = fs.readdirSync(target)
      if (target === dir && ++entryReads === 2 && kind === 'entries') entries.push('EXTRA')
      return entries
    }
    preserved(f, () => createStore(f.context, io).get(id), kind === 'directory'
      ? 'REFERENCE_DIRECTORY_CHANGED' : kind === 'marker' ? 'REFERENCE_CONFLICT' : 'REFERENCE_INCOMPLETE')
  }
})

const failed = rows.filter(row => !row.passed).length
const modulePath = require.resolve('./public-reference-store')
console.log(JSON.stringify({ node: process.version, executable: process.execPath,
  module: { path: modulePath, sha256: hash(fs.readFileSync(modulePath)) }, fixtures,
  tests: rows.length, passed: rows.length - failed, failed, skipped: 0,
  elapsedMs: Math.round(performance.now() - started), rows,
  limits: 'Fresh retained public synthetic fixtures. Real Windows filesystem positive/corruption checks; labelled IO doubles for link/identity/read/write/race faults. New store objects, not OS restart. No privileged links, crash/power-loss/directory durability, exhaustive reparse-tag qualification, ciphertext validation, private recovery, app/build/GUI/VM/network or funds. Inventories exclude access times.' }, null, 2))
process.exitCode = failed ? 1 : 0
