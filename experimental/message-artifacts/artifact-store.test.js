const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { requireGuest } = require('../a1/guest')
const { createArtifactStore, MAX_ARTIFACT_BYTES } = require('./artifact-store')

requireGuest('offline')

function fixture(io = fs) {
  const parent = fs.realpathSync.native('C:\\FinneyA1Lab\\fixtures')
  const root = fs.mkdtempSync(path.join(parent, 'finney-artifact-'))
  const context = { root, network: 'xec-regtest', profile: 'client-b' }
  return { root, context, store: createArtifactStore(context, io) }
}

function faultProvider(method, occurrence, after = false) {
  const io = Object.create(fs)
  let count = 0
  io[method] = (...args) => {
    count += 1
    if (count !== occurrence) return fs[method](...args)
    if (after) fs[method](...args)
    else if (method === 'writeFileSync') fs.writeSync(args[0], args[1].subarray(0, 3))
    const error = new Error('synthetic provider fault')
    error.code = method === 'writeFileSync' ? 'ENOSPC' : 'EIO'
    throw error
  }
  return io
}

function assertFault(method, occurrence, after = false) {
  const f = fixture(faultProvider(method, occurrence, after))
  const bytes = Buffer.from('synthetic opaque ciphertext')
  assert.throws(() => f.store.put(bytes), { code: 'ARTIFACT_IO_FAILED' })
  const entries = fs.readdirSync(f.root)
  assert.equal(entries.length, 1)
  const directory = path.join(f.root, entries[0])
  const inventory = () => fs.readdirSync(directory).map(name => [name,
    fs.lstatSync(path.join(directory, name)).isDirectory() ? 'directory' :
      fs.readFileSync(path.join(directory, name)).toString('hex')])
  const before = inventory()
  const fresh = createArtifactStore(f.context)
  assert.throws(() => fresh.put(bytes), { code: 'ARTIFACT_INCOMPLETE' })
  assert.deepEqual(inventory(), before)
}

test('exact store, reopen and idempotent retry retain one artifact', () => {
  const f = fixture()
  const bytes = Buffer.from([0, 255, 3, 0, 8])
  const id = f.store.put(bytes)
  assert.match(id, /^[0-9a-f]{64}$/)
  const directory = path.join(f.root, id)
  const files = ['complete.json', 'payload.bin']
  const before = files.map(name => fs.readFileSync(path.join(directory, name)))
  const reopened = createArtifactStore(f.context)
  assert.deepEqual(reopened.get(id), bytes)
  assert.equal(reopened.put(bytes), id)
  assert.equal(fs.readdirSync(f.root).length, 1)
  assert.deepEqual(files.map(name => fs.readFileSync(path.join(directory, name))), before)
})

test('caller and returned buffer mutations cannot change the retained payload', () => {
  const input = Buffer.from('synthetic original')
  const expected = Buffer.from(input)
  const io = Object.create(fs)
  io.writeFileSync = (...args) => {
    input.fill(0)
    return fs.writeFileSync(...args)
  }
  const f = fixture(io)
  const id = f.store.put(input)
  input.fill(0)
  f.store.get(id).fill(1)
  assert.deepEqual(f.store.get(id), expected)
})

test('private network/profile binding is immutable and rejects cross-context copies', () => {
  const f = fixture()
  const id = f.store.put(Buffer.from('synthetic context'))
  f.context.profile = 'client-a'
  assert.deepEqual(f.store.get(id), Buffer.from('synthetic context'))
  assert.throws(() => createArtifactStore(f.context).get(id), { code: 'ARTIFACT_CONFLICT' })
  assert.throws(() => createArtifactStore({ ...f.context, network: 'xec-testnet', profile: 'client-b' }).get(id),
    { code: 'ARTIFACT_CONFLICT' })
  for (const context of [{ ...f.context, network: 'xec-mainnet' },
    { ...f.context, profile: '../client-b' }, { ...f.context, root: 'relative' }]) {
    assert.throws(() => createArtifactStore(context), { code: 'ARTIFACT_INVALID_CONTEXT' })
  }
})

test('bounded opaque buffers and exact ID grammar refuse invalid input without writes', () => {
  const f = fixture()
  for (const input of ['', new Uint8Array(1), Buffer.alloc(0), Buffer.alloc(MAX_ARTIFACT_BYTES + 1),
    Buffer.from(new SharedArrayBuffer(8))]) {
    assert.throws(() => f.store.put(input), { code: 'ARTIFACT_INVALID_BYTES' })
  }
  for (const id of ['../payload.bin', 'A'.repeat(64), 'a'.repeat(64) + '\n', 'a'.repeat(63), null]) {
    assert.throws(() => f.store.get(id), { code: 'ARTIFACT_INVALID_ID' })
  }
  assert.deepEqual(fs.readdirSync(f.root), [])
  const maximum = Buffer.alloc(MAX_ARTIFACT_BYTES, 7)
  assert.deepEqual(f.store.get(f.store.put(maximum)), maximum)
})

test('payload truncation or same-length tampering refuses both get and retry', () => {
  for (const truncated of [true, false]) {
    const f = fixture()
    const bytes = Buffer.from('synthetic retained bytes')
    const id = f.store.put(bytes)
    const changed = truncated ? bytes.subarray(0, 3) : Buffer.alloc(bytes.length, 9)
    fs.writeFileSync(path.join(f.root, id, 'payload.bin'), changed)
    assert.throws(() => f.store.get(id), { code: 'ARTIFACT_CONFLICT' })
    assert.throws(() => f.store.put(bytes), { code: 'ARTIFACT_CONFLICT' })
    assert.deepEqual(fs.readFileSync(path.join(f.root, id, 'payload.bin')), changed)
  }
})

test('missing, oversized or substituted completion refuses without repair', () => {
  for (const replacement of [null, Buffer.alloc(513, 0), Buffer.from('{"version":2}')]) {
    const f = fixture()
    const bytes = Buffer.from('synthetic completion')
    const id = f.store.put(bytes)
    const marker = path.join(f.root, id, 'complete.json')
    if (replacement === null) fs.renameSync(marker, path.join(f.root, id, 'preserved-complete.json'))
    else fs.writeFileSync(marker, replacement)
    assert.throws(() => f.store.get(id))
    assert.throws(() => f.store.put(bytes))
  }
})

test('unexpected entries and pre-existing partial directories remain refused and intact', () => {
  const f = fixture()
  const bytes = Buffer.from('synthetic partial')
  const id = f.store.put(bytes)
  fs.writeFileSync(path.join(f.root, id, 'unexpected'), 'preserved')
  assert.throws(() => f.store.get(id), { code: 'ARTIFACT_INCOMPLETE' })
  assert.throws(() => f.store.put(bytes), { code: 'ARTIFACT_INCOMPLETE' })
  assert.equal(fs.readFileSync(path.join(f.root, id, 'unexpected'), 'utf8'), 'preserved')
})

test('real hard-linked payload refuses without altering either link', () => {
  const f = fixture()
  const id = f.store.put(Buffer.from('synthetic linked bytes'))
  const payload = path.join(f.root, id, 'payload.bin')
  const alias = path.join(f.root, 'preserved-hardlink')
  fs.linkSync(payload, alias)
  assert.throws(() => f.store.get(id), { code: 'ARTIFACT_UNSAFE_PATH' })
  assert.equal(fs.lstatSync(payload).nlink, 2)
})

test('provider-injected reparse metadata and root replacement refuse', () => {
  const f = fixture()
  const id = f.store.put(Buffer.from('synthetic path'))
  for (const changeRoot of [false, true]) {
    const io = Object.create(fs)
    let enabled = false
    io.lstatSync = (target, options) => {
      const info = fs.lstatSync(target, options)
      if (enabled && target === (changeRoot ? f.root : path.join(f.root, id, 'payload.bin'))) {
        if (changeRoot) info.ino += 1n
        else info.isSymbolicLink = () => true
      }
      return info
    }
    const store = createArtifactStore(f.context, io)
    enabled = true
    assert.throws(() => store.get(id), { code: changeRoot ? 'ARTIFACT_ROOT_CHANGED' : 'ARTIFACT_UNSAFE_PATH' })
  }
})

test('injected ENOSPC payload write preserves partial bytes without completion', () => {
  assertFault('writeFileSync', 1)
})

test('injected payload flush failure refuses acknowledgement and retry', () => {
  assertFault('fsyncSync', 1)
})

test('injected lost payload-close acknowledgement refuses without completion', () => {
  assertFault('closeSync', 1, true)
})

test('injected completion write or flush failure cannot acknowledge storage', () => {
  assertFault('writeFileSync', 2)
  assertFault('fsyncSync', 2)
})

test('injected lost completion-close acknowledgement cannot create the commit marker', () => {
  assertFault('closeSync', 2, true)
})

test('injected short read refuses rather than returning partial bytes', () => {
  const f = fixture()
  const id = f.store.put(Buffer.from('synthetic short read'))
  const io = Object.create(fs)
  io.readSync = () => 0
  assert.throws(() => createArtifactStore(f.context, io).get(id), { code: 'ARTIFACT_INCOMPLETE' })
})

test('injected commit-marker creation failure preserves both files as incomplete', () => {
  assertFault('mkdirSync', 2)
})
