'use strict'

// PURE CONTRACT TESTS. Real coordinator/bridge/policy, process and channel
// doubles, synthetic ciphertext, simulated clocks. No native load, OS child,
// packaging, guest-admission bypass, or actual child-exit evidence.
const test = require('node:test')
const assert = require('node:assert/strict')
const { createPeerBootstrap } = require('../app/peer-bootstrap')
const { createPreparation, DOCUMENT_URL } = require('../app/policy')
const { createCoordinator } = require('../../two-process-session/coordinator')
const { Clock, ChildDouble, RUN, flush } = require('../../two-process-session/test/coordinator-helpers')

const CLOSED = { ok: false, code: 'CLOSED' }

function gate(op) {
  let captured
  return {
    onSend(child, request, callback) {
      if (request.op !== op) return false
      captured = { child, request, callback }
      return true
    },
    get current() { return captured },
    resolve(options) {
      assert.ok(captured, `expected pending ${op}`)
      const { child, request, callback } = captured
      child.reply(request, callback, options)
    },
  }
}

function fixture(options = {}) {
  const clock = new Clock()
  const shared = { serial: 0, text: new Map() }
  const children = []
  const spawns = []
  let factories = 0
  let unavailable = 0
  const bootstrap = createPeerBootstrap({ runId: RUN,
    createCoordinator(config) {
      factories += 1
      assert.equal(config.run, RUN)
      return createCoordinator({ ...config, setTimer: clock.set, clearTimer: clock.clear })
    },
    spawnChild(endpoint) {
      spawns.push(endpoint)
      if (options.failSecondSpawn && endpoint === 'client-b') throw new Error('private launcher detail')
      const child = new ChildDouble(endpoint, shared, options[endpoint] || {})
      children.push(child)
      return child
    },
    onUnavailable() { unavailable += 1 },
  })
  return { bootstrap, clock, shared, children, spawns,
    child: endpoint => children.find(child => child.endpoint === endpoint),
    factories: () => factories, unavailable: () => unavailable }
}

function view(adapter) {
  const frame = { parent: null, url: DOCUMENT_URL }
  const contents = { mainFrame: frame, isDestroyed: () => false, getURL: () => DOCUMENT_URL }
  const window = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: frame }
  return { frame, contents, window, event,
    policy: createPreparation({ getWindow: () => window, adapter }) }
}

function operations(f) {
  return f.children.flatMap(child => child.requests
    .filter(request => ['prepare', 'receive'].includes(request.op))
    .map(request => [child.endpoint, request.op]))
}

test('window bridge prepares h, rejects empty, prepares i, and returns verified metadata only', async () => {
  const f = fixture()
  const adapter = await f.bootstrap.start()
  const v = view(adapter)
  assert.deepEqual(Object.keys(adapter).sort(), ['close', 'prepare'])
  const first = await v.policy.prepare(v.event, { version: 1, text: 'h' })
  assert.deepEqual(first, { ok: true, artifactId: '1'.padStart(64, '0'),
    ciphertextBytes: Buffer.byteLength('double-ciphertext-1'), verified: true })
  const beforeEmpty = operations(f)
  assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: '' }),
    { ok: false, code: 'INVALID_REQUEST' })
  assert.deepEqual(operations(f), beforeEmpty)
  const second = await v.policy.prepare(v.event, { version: 1, text: 'i' })
  assert.deepEqual(second, { ok: true, artifactId: '2'.padStart(64, '0'),
    ciphertextBytes: Buffer.byteLength('double-ciphertext-2'), verified: true })
  assert.deepEqual(f.spawns, ['client-a', 'client-b'])
  assert.equal(f.factories(), 1)
  assert.deepEqual(f.child('client-a').requests.filter(request => request.op === 'prepare')
    .map(request => request.payload.text), ['h', 'i'])
  assert.equal(f.child('client-b').requests.filter(request => request.op === 'receive').length, 2)
  assert.ok(!f.child('client-b').requests.some(request => request.op === 'prepare'))
  for (const result of [first, second]) {
    assert.deepEqual(Object.keys(result).sort(), ['artifactId', 'ciphertextBytes', 'ok', 'verified'])
  }
  const report = await v.policy.close()
  assert.equal(report.ok, true)
  assert.ok(report.children.every(child => child.shutdownAcknowledged && child.exitObserved &&
    child.exitCode === 0 && !child.terminationRequested))
  assert.equal(await f.bootstrap.close(), report)
  assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'later' }), CLOSED)
  await assert.rejects(f.bootstrap.start())
  assert.equal(f.factories(), 1)
  assert.equal(f.clock.jobs.size, 0)
})

test('frame, origin and exact request validation remain ahead of the two-process capability', async () => {
  const f = fixture()
  const v = view(await f.bootstrap.start())
  const request = { version: 1, text: 'fixture' }
  for (let i = 0; i < 25; i += 1) {
    assert.deepEqual(await v.policy.prepare({ sender: {}, senderFrame: v.frame }, request),
      { ok: false, code: 'DENIED' })
  }
  for (const frame of [null, { ...v.frame }, { parent: {}, url: DOCUMENT_URL }]) {
    assert.equal((await v.policy.prepare({ sender: v.contents, senderFrame: frame }, request)).code, 'DENIED')
  }
  v.frame.parent = {}
  assert.equal((await v.policy.prepare(v.event, request)).code, 'DENIED')
  v.frame.parent = null
  for (const url of [DOCUMENT_URL + '?x=1', DOCUMENT_URL + '#x', 'https://example.invalid/']) {
    v.frame.url = url
    assert.equal((await v.policy.prepare(v.event, request)).code, 'DENIED')
  }
  v.frame.url = DOCUMENT_URL
  v.contents.getURL = () => DOCUMENT_URL + '#stale'
  assert.equal((await v.policy.prepare(v.event, request)).code, 'DENIED')
  v.contents.getURL = () => DOCUMENT_URL
  v.window.isDestroyed = () => true
  assert.equal((await v.policy.prepare(v.event, request)).code, 'DENIED')
  v.window.isDestroyed = () => false
  v.contents.isDestroyed = () => true
  assert.equal((await v.policy.prepare(v.event, request)).code, 'DENIED')
  v.contents.isDestroyed = () => false
  let getterCalls = 0
  const accessor = { version: 1, get text() { getterCalls += 1; return 'x' } }
  const invalid = [{}, [], { version: 2, text: 'x' }, { ...request, extra: 1 }, accessor,
    { version: 1, text: '' }, { version: 1, text: '\ud800' },
    { version: 1, text: '\u20ac'.repeat(342) }, Object.assign(Object.create({}), request)]
  for (const value of invalid) {
    assert.deepEqual(await v.policy.prepare(v.event, value), { ok: false, code: 'INVALID_REQUEST' })
  }
  assert.equal(getterCalls, 0)
  assert.deepEqual(operations(f), [])
  assert.equal((await v.policy.prepare(v.event, request)).verified, true)
  assert.equal((await v.policy.close()).ok, true)
})

test('main and coordinator attempt budgets still count invalid or busy submissions without queuing', async () => {
  const f = fixture()
  const v = view(await f.bootstrap.start())
  for (let i = 0; i < 20; i += 1) {
    assert.equal((await v.policy.prepare(v.event, {})).code, 'INVALID_REQUEST')
  }
  assert.equal((await v.policy.prepare(v.event, { version: 1, text: 'later' })).code, 'LIMIT')
  assert.deepEqual(operations(f), [])
  await v.policy.close()

  const invalid = fixture()
  const invalidAdapter = await invalid.bootstrap.start()
  for (let i = 0; i < 20; i += 1) {
    assert.equal((await invalidAdapter.prepare('')).code, 'INVALID_REQUEST')
  }
  assert.equal((await invalidAdapter.prepare('later')).code, 'LIMIT')
  assert.deepEqual(operations(invalid), [])
  await invalid.bootstrap.close()

  const pending = gate('prepare')
  const busy = fixture({ 'client-a': pending })
  const adapter = await busy.bootstrap.start()
  const first = adapter.prepare('h')
  for (let i = 1; i < 20; i += 1) assert.equal((await adapter.prepare('i')).code, 'BUSY')
  assert.equal((await adapter.prepare('later')).code, 'LIMIT')
  pending.resolve()
  assert.equal((await first).verified, true)
  assert.equal(busy.child('client-a').requests.filter(request => request.op === 'prepare').length, 1)
  await busy.bootstrap.close()
})

test('successful sending is insufficient; only matching recipient text releases success', async () => {
  for (const mismatch of [false, true]) {
    const pending = gate('receive')
    const f = fixture({ 'client-b': pending })
    const v = view(await f.bootstrap.start())
    let settled = false
    const result = v.policy.prepare(v.event, { version: 1, text: 'h' }).then(value => {
      settled = true
      return value
    })
    await flush()
    assert.ok(pending.current)
    pending.current.callback()
    await flush()
    assert.equal(settled, false, 'send callback is not a recipient verification')
    pending.resolve({ callback: false, payload: { text: mismatch ? 'i' : 'h' } })
    if (mismatch) {
      assert.deepEqual(await result, CLOSED)
      assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'again' }), CLOSED)
      assert.equal((await v.policy.close()).ok, false)
      assert.equal(f.unavailable(), 1)
    } else {
      assert.equal((await result).verified, true)
      assert.equal((await v.policy.close()).ok, true)
    }
    assert.deepEqual(f.spawns, ['client-a', 'client-b'])
    assert.equal(f.child('client-a').requests.filter(request => request.op === 'prepare').length, 1)
  }
})

test('UI close seals admission immediately and suppresses pending prepare or receive success', async () => {
  for (const stage of ['prepare', 'receive']) {
    const pending = gate(stage)
    const f = fixture({ [stage === 'prepare' ? 'client-a' : 'client-b']: pending })
    const adapter = await f.bootstrap.start()
    const v = view(adapter)
    const operation = v.policy.prepare(v.event, { version: 1, text: 'h' })
    await flush()
    const closing = v.policy.close()
    assert.equal(v.policy.close(), closing)
    assert.equal(adapter.close(), f.bootstrap.close())
    assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'i' }), CLOSED)
    assert.deepEqual(await adapter.prepare('i'), CLOSED)
    await flush()
    assert.ok(!f.children.some(child => child.requests.some(request => request.op === 'shutdown')))
    pending.resolve()
    assert.deepEqual(await operation, CLOSED)
    assert.equal((await closing).ok, true)
    if (stage === 'prepare') assert.ok(!f.child('client-b').requests.some(request => request.op === 'receive'))
  }
})

test('asynchronous close reports acknowledged shutdown separately from observed direct-child exit', async () => {
  const f = fixture({ 'client-a': { exitOnShutdown: false }, 'client-b': { exitOnShutdown: false } })
  const adapter = await f.bootstrap.start()
  const v = view(adapter)
  const cleanup = f.bootstrap.close()
  assert.equal(f.bootstrap.close(), cleanup)
  assert.equal(adapter.close(), cleanup)
  let finished = false
  const result = v.policy.close().then(report => { finished = true; return report })
  await flush()
  assert.equal(finished, false)
  assert.ok(f.children.every(child => child.requests.at(-1).op === 'shutdown'))
  for (const child of f.children) {
    child.connected = false
    child.emit('disconnect')
    child.emit('exit', 0, null)
  }
  const report = await result
  assert.equal(report.ok, true)
  assert.equal(report.unobservedDirectChildren, 0)
  assert.equal(report.descendantControl, 'not-established')
  assert.ok(report.children.every(child => child.shutdownAcknowledged && child.exitObserved &&
    !child.terminationRequested))
  assert.equal(report, await cleanup)

  const unobserved = fixture({ 'client-a': { exitOnShutdown: false, exitOnKill: false },
    'client-b': { exitOnShutdown: false, exitOnKill: false } })
  const stalled = view(await unobserved.bootstrap.start())
  let stalledFinished = false
  const stalledClose = stalled.policy.close().then(value => { stalledFinished = true; return value })
  await flush()
  await unobserved.clock.advance(3000)
  assert.equal(stalledFinished, false)
  assert.ok(unobserved.children.every(child => child.kills.length === 1))
  await unobserved.clock.advance(3000)
  const unconfirmed = await stalledClose
  assert.equal(unconfirmed.ok, false)
  assert.equal(unconfirmed.failure, 'EXIT_TIMEOUT')
  assert.equal(unconfirmed.unobservedDirectChildren, 2)
  assert.ok(unconfirmed.children.every(child => child.shutdownAcknowledged && !child.exitObserved &&
    child.terminationRequested && child.terminationAccepted))
  assert.equal(unconfirmed.descendantControl, 'not-established')
  assert.deepEqual(await stalled.policy.prepare(stalled.event, { version: 1, text: 'later' }), CLOSED)
})

test('child failure, ambiguous delivery and lifetime expiry close the window capability without restart', async () => {
  for (const fault of ['exit', 'error', 'ambiguous', 'lifetime']) {
    const f = fixture()
    const v = view(await f.bootstrap.start())
    const child = f.child('client-a')
    if (fault === 'exit') child.emit('exit', 1, null)
    if (fault === 'error') child.emit('error', new Error('private channel detail'))
    if (fault === 'ambiguous') child.options.sendFalse = true
    if (fault === 'lifetime') await f.clock.advance(120000)
    assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'h' }), CLOSED)
    const before = operations(f)
    assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'i' }), CLOSED)
    assert.deepEqual(operations(f), before)
    const report = await v.policy.close()
    assert.equal(report.ok, false)
    if (fault === 'lifetime') assert.equal(report.failure, 'LIFETIME_TIMEOUT')
    await assert.rejects(f.bootstrap.start())
    assert.equal(f.factories(), 1)
    assert.equal(f.unavailable(), 1)
    assert.deepEqual(f.spawns, ['client-a', 'client-b'])
  }
})

test('startup cancellation and partial launch retain only directly owned children', async () => {
  const neverStarted = fixture()
  assert.equal((await neverStarted.bootstrap.close()).ok, true)
  await assert.rejects(neverStarted.bootstrap.start())
  assert.deepEqual(neverStarted.spawns, [])

  const partial = fixture({ failSecondSpawn: true })
  await assert.rejects(partial.bootstrap.start())
  const partialReport = await partial.bootstrap.close()
  assert.equal(partialReport.ok, false)
  assert.equal(partialReport.children.length, 1)
  assert.equal(partialReport.children[0].endpoint, 'client-a')
  assert.equal(partialReport.children[0].exitObserved, true)
  assert.equal(partial.children[0].kills.length, 1)

  const pending = gate('open')
  const cancelled = fixture({ 'client-a': pending })
  const starting = assert.rejects(cancelled.bootstrap.start())
  await flush()
  const closing = cancelled.bootstrap.close()
  await starting
  const report = await closing
  assert.equal(report.ok, false)
  assert.equal(report.failure, 'START_CANCELLED')
  assert.equal(cancelled.child('client-b').requests.length, 0)
  assert.ok(!cancelled.children.some(child => child.requests.some(request => request.op === 'shutdown')))
  assert.ok(cancelled.children.every(child => child.kills.length === 1))
  await assert.rejects(cancelled.bootstrap.start())
})

test('policy preserves asynchronous close rejection instead of reporting clean ownership', async () => {
  const error = new Error('synthetic lifecycle unavailable')
  let closes = 0
  const v = view({ prepare() { throw new Error('closed adapter must not prepare') },
    close() { closes += 1; return Promise.reject(error) } })
  const closing = v.policy.close()
  assert.equal(v.policy.close(), closing)
  await assert.rejects(closing, value => value === error)
  assert.equal(closes, 1)
  assert.deepEqual(await v.policy.prepare(v.event, { version: 1, text: 'h' }), CLOSED)
})
