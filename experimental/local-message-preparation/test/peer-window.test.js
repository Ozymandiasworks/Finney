const test = require('node:test')
const assert = require('node:assert/strict')
const { Buffer } = require('node:buffer')
const { createPeerBootstrap } = require('../app/peer-bootstrap')
const { createPreparation, DOCUMENT_URL } = require('../app/policy')
const { createPeerPreparationAdapter } = require('../../two-client-session/preparation-adapter')

const RUN = '1'.repeat(32)
const ID = 'a'.repeat(64)
const REQUEST = { version: 1, text: 'synthetic text' }
const METADATA = { ok: true, artifactId: ID, ciphertextBytes: 3, verified: true }

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture(options = {}) {
  const trace = []
  const stores = []
  const addresses = []
  const gate = deferred()
  const entered = deferred()
  const busy = new Set()
  const closed = []
  let prematureClose = false
  let plaintext
  const bundles = { a: { identityKey: Buffer.alloc(33, 17) }, b: { identityKey: Buffer.alloc(33, 34) } }
  const endpoints = {}
  async function stage(name, value) {
    trace.push(name)
    busy.add(name)
    try {
      if (options.gate === name) { entered.resolve(); await gate.promise }
      if (options.fail === name) throw new Error('private fixture failure')
      return value
    } finally { busy.delete(name) }
  }
  for (const name of ['a', 'b']) {
    const peer = name === 'a' ? 'b' : 'a'
    endpoints[name] = {
      get publicBundle() { trace.push('public-' + name); return bundles[name] },
      bindPeer(binding) {
        assert.equal(binding.address, addresses[name === 'a' ? 1 : 0])
        assert.equal(binding.bundle, bundles[peer])
        assert.notEqual(binding.expectedIdentityKey, bundles[peer].identityKey)
        assert.deepEqual(binding.expectedIdentityKey, Buffer.alloc(33, peer === 'a' ? 17 : 34))
        binding.expectedIdentityKey[0] = 0
        assert.equal(bundles[peer].identityKey[0], peer === 'a' ? 17 : 34)
        return stage('bind-' + name)
      },
      prepareText(text) {
        assert.equal(name, 'a')
        plaintext = text
        return stage('prepare', { id: ID, type: 3, length: 3 })
      },
      readPrepared(id) {
        assert.equal(name, 'a')
        assert.equal(id, ID)
        return stage('read', { type: 3, bytes: Buffer.from([1, 2, 3]) })
      },
      receive(packet) {
        assert.equal(name, 'b')
        assert.deepEqual([...packet.bytes], [1, 2, 3])
        return stage('receive', options.mismatch ? 'different' : plaintext)
      },
      close() {
        trace.push('close-' + name)
        closed.push(name)
        if (busy.size) prematureClose = true
        if (busy.size || options.closeThrows) throw new Error('private close failure')
      },
    }
  }
  const signal = { ProtocolAddress: { new(name, device) {
    assert.equal(device, 1)
    const address = { name, device }
    addresses.push(address)
    trace.push('address-' + (addresses.length === 1 ? 'a' : 'b'))
    return address
  } } }
  const bootstrap = createPeerBootstrap({ signal, runId: RUN,
    senderRoot: 'C:\\fixture\\artifacts\\client-a', recipientRoot: 'C:\\fixture\\artifacts\\client-b',
    createArtifactStore(context) {
      const store = { ...context }
      stores.push(store)
      trace.push('store-' + (stores.length === 1 ? 'a' : 'b'))
      return store
    },
    createEphemeralClient(context) {
      assert.equal(context.signal, signal)
      const index = addresses.indexOf(context.address)
      assert.equal(context.artifactStore, stores[index])
      const name = index === 0 ? 'a' : 'b'
      return stage('create-' + name, endpoints[name])
    },
    createPeerPreparationAdapter(pair) {
      trace.push('adapter')
      assert.equal(pair.sender, endpoints.a)
      assert.equal(pair.recipient, endpoints.b)
      if (options.fail === 'adapter') throw new Error('private adapter failure')
      if (options.fail === 'adapter-shape') return {}
      return createPeerPreparationAdapter(pair)
    },
  })
  return { bootstrap, trace, stores, addresses, gate, entered, closed,
    prematureClose: () => prematureClose }
}

function view(adapter) {
  const frame = { parent: null, url: DOCUMENT_URL }
  const contents = { mainFrame: frame, isDestroyed: () => false, getURL: () => DOCUMENT_URL }
  const window = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: frame }
  return { frame, contents, window, event,
    policy: createPreparation({ getWindow: () => window, adapter }) }
}

async function unavailable(promise) {
  await assert.rejects(promise, error => {
    assert.equal(error.message, 'PEER_PREPARATION_UNAVAILABLE')
    assert.equal(error.code, 'PEER_PREPARATION_UNAVAILABLE')
    assert.equal(error.cause, undefined)
    return true
  })
}

test('trusted peer bootstrap preserves authorization and closes every pending boundary', { timeout: 10000 }, async () => {
  const ready = fixture()
  const adapter = await ready.bootstrap.start()
  assert.deepEqual(ready.trace, ['address-a', 'address-b', 'store-a', 'store-b', 'create-a',
    'create-b', 'public-a', 'public-b', 'bind-a', 'bind-b', 'adapter'])
  assert.deepEqual(ready.addresses.map(address => address.name), ['fixture-a-' + RUN, 'fixture-b-' + RUN])
  assert.deepEqual(ready.stores.map(store => [store.root, store.network, store.profile]), [
    ['C:\\fixture\\artifacts\\client-a', 'xec-regtest', 'client-a'],
    ['C:\\fixture\\artifacts\\client-b', 'xec-regtest', 'client-b'],
  ])
  assert.notEqual(ready.stores[0], ready.stores[1])
  const allowed = view(adapter)
  const beforeRequests = [...ready.trace]
  for (let i = 0; i < 25; i += 1) {
    assert.deepEqual(await allowed.policy.prepare({ sender: {}, senderFrame: allowed.frame }, REQUEST),
      { ok: false, code: 'DENIED' })
  }
  for (const frame of [null, { ...allowed.frame }, { parent: {}, url: DOCUMENT_URL }]) {
    assert.deepEqual(await allowed.policy.prepare({ sender: allowed.contents, senderFrame: frame }, REQUEST),
      { ok: false, code: 'DENIED' })
  }
  allowed.frame.parent = {}
  assert.equal((await allowed.policy.prepare(allowed.event, REQUEST)).code, 'DENIED')
  allowed.frame.parent = null
  for (const url of [DOCUMENT_URL + '?x=1', DOCUMENT_URL + '#x', 'https://example.invalid/']) {
    allowed.frame.url = url
    assert.equal((await allowed.policy.prepare(allowed.event, REQUEST)).code, 'DENIED')
  }
  allowed.frame.url = DOCUMENT_URL
  allowed.contents.getURL = () => DOCUMENT_URL + '#stale'
  assert.equal((await allowed.policy.prepare(allowed.event, REQUEST)).code, 'DENIED')
  allowed.contents.getURL = () => DOCUMENT_URL
  allowed.window.isDestroyed = () => true
  assert.equal((await allowed.policy.prepare(allowed.event, REQUEST)).code, 'DENIED')
  allowed.window.isDestroyed = () => false
  allowed.contents.isDestroyed = () => true
  assert.equal((await allowed.policy.prepare(allowed.event, REQUEST)).code, 'DENIED')
  allowed.contents.isDestroyed = () => false
  let getterCalls = 0
  const accessor = { version: 1, get text() { getterCalls += 1; return 'x' } }
  const invalid = [{}, [], { version: 2, text: 'x' }, { ...REQUEST, extra: 1 }, accessor,
    { version: 1, text: '' }, { version: 1, text: '\ud800' },
    { version: 1, text: '\u20ac'.repeat(342) }, Object.assign(Object.create({}), REQUEST)]
  for (const request of invalid) {
    assert.deepEqual(await allowed.policy.prepare(allowed.event, request), { ok: false, code: 'INVALID_REQUEST' })
  }
  assert.equal(getterCalls, 0)
  assert.deepEqual(ready.trace, beforeRequests)
  assert.deepEqual(await allowed.policy.prepare(allowed.event, REQUEST), METADATA)
  assert.deepEqual(ready.trace.slice(beforeRequests.length), ['prepare', 'read', 'receive'])
  await unavailable(ready.bootstrap.start())
  allowed.policy.close()
  ready.bootstrap.close()
  assert.deepEqual(ready.closed, ['a', 'b'])
  const afterClose = [...ready.trace]
  assert.deepEqual(await allowed.policy.prepare(allowed.event, REQUEST), { ok: false, code: 'CLOSED' })
  assert.deepEqual(ready.trace, afterClose)

  const quota = fixture()
  const limited = view(await quota.bootstrap.start())
  const beforeQuota = [...quota.trace]
  for (let i = 0; i < 20; i += 1) {
    assert.equal((await limited.policy.prepare(limited.event, {})).code, 'INVALID_REQUEST')
  }
  assert.equal((await limited.policy.prepare(limited.event, REQUEST)).code, 'LIMIT')
  assert.deepEqual(quota.trace, beforeQuota)
  limited.policy.close()
  quota.bootstrap.close()

  const busy = fixture({ gate: 'prepare' })
  const overlapping = view(await busy.bootstrap.start())
  const first = overlapping.policy.prepare(overlapping.event, REQUEST)
  await busy.entered.promise
  for (let i = 1; i < 20; i += 1) {
    assert.equal((await overlapping.policy.prepare(overlapping.event, i === 1 ? {} : REQUEST)).code, 'BUSY')
  }
  assert.equal((await overlapping.policy.prepare(overlapping.event, REQUEST)).code, 'LIMIT')
  assert.equal(busy.trace.filter(step => step === 'prepare').length, 1)
  busy.gate.resolve()
  assert.deepEqual(await first, METADATA)
  assert.equal((await overlapping.policy.prepare(overlapping.event, REQUEST)).code, 'LIMIT')
  overlapping.policy.close()
  busy.bootstrap.close()

  for (const failure of ['create-a', 'create-b', 'bind-a', 'bind-b', 'adapter', 'adapter-shape']) {
    const f = fixture({ fail: failure, closeThrows: true })
    await unavailable(f.bootstrap.start())
    assert.deepEqual(f.closed, failure === 'create-a' ? [] : failure === 'create-b' ? ['a'] : ['a', 'b'])
    const before = [...f.trace]
    f.bootstrap.close()
    await unavailable(f.bootstrap.start())
    assert.deepEqual(f.trace, before)
    assert.equal(f.prematureClose(), false)
  }

  const stoppedBeforeStart = fixture()
  stoppedBeforeStart.bootstrap.close()
  await unavailable(stoppedBeforeStart.bootstrap.start())
  assert.deepEqual(stoppedBeforeStart.trace, [])

  for (const boundary of ['create-a', 'create-b', 'bind-a', 'bind-b']) {
    for (const reject of [false, true]) {
      const f = fixture({ gate: boundary, closeThrows: true })
      const stopped = unavailable(f.bootstrap.start())
      await f.entered.promise
      const paused = [...f.trace]
      f.bootstrap.close()
      f.bootstrap.close()
      assert.deepEqual(f.trace, paused)
      if (reject) f.gate.reject(new Error('private pending failure'))
      else f.gate.resolve()
      await stopped
      const expected = boundary === 'create-a' ? (reject ? [] : ['a']) :
        boundary === 'create-b' && reject ? ['a'] : ['a', 'b']
      assert.deepEqual(f.closed, expected)
      assert.deepEqual(f.trace, [...paused, ...expected.map(name => 'close-' + name)])
      assert.equal(f.prematureClose(), false)
      await unavailable(f.bootstrap.start())
    }
  }

  for (const boundary of ['prepare', 'read', 'receive']) {
    const f = fixture({ gate: boundary, closeThrows: true })
    const v = view(await f.bootstrap.start())
    const operation = v.policy.prepare(v.event, REQUEST)
    await f.entered.promise
    const paused = [...f.trace]
    v.policy.close()
    f.bootstrap.close()
    assert.deepEqual(f.trace, paused)
    assert.deepEqual(await v.policy.prepare(v.event, REQUEST), { ok: false, code: 'CLOSED' })
    f.gate.resolve()
    assert.deepEqual(await operation, { ok: false, code: 'CLOSED' })
    assert.deepEqual(f.trace, [...paused, 'close-a', 'close-b'])
    assert.equal(f.prematureClose(), false)
  }

  for (const options of [{ fail: 'prepare' }, { fail: 'read' }, { fail: 'receive' }, { mismatch: true }]) {
    const f = fixture(options)
    const terminal = view(await f.bootstrap.start())
    assert.deepEqual(await terminal.policy.prepare(terminal.event, REQUEST), { ok: false, code: 'CLOSED' })
    const failed = [...f.trace]
    assert.deepEqual(f.closed, ['a', 'b'])
    assert.deepEqual(await terminal.policy.prepare(terminal.event, REQUEST), { ok: false, code: 'CLOSED' })
    f.bootstrap.close()
    assert.deepEqual(f.trace, failed)
    assert.equal(f.prematureClose(), false)
  }
})
