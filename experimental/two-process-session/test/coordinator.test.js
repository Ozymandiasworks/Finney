'use strict'

// PURE TEST: process/channel doubles and synthetic opaque bytes only.
// This is not evidence of native cryptography, IPC delivery, or OS termination.
const assert = require('node:assert/strict')
const test = require('node:test')
const { createCoordinator } = require('../coordinator')
const { encodeResponse } = require('../protocol')
const { fixture, ChildDouble, flush } = require('./coordinator-helpers')

const CLOSED = { ok: false, code: 'CLOSED' }

async function started(options) {
  const result = fixture(options)
  assert.deepEqual(await result.coordinator.start(), { ok: true })
  return result
}

async function failsClosed(f, exchange) {
  assert.deepEqual(await exchange, CLOSED)
  assert.deepEqual(await f.coordinator.exchange('client-a', 'later'), CLOSED)
  const report = await f.coordinator.close()
  assert.equal(report.ok, false)
  assert.equal(report.unobservedDirectChildren, 0)
  assert.ok(f.children.every(child => child.kills.length <= 1))
  return report
}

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

test('coordinator owns two distinct process doubles, pins their public bundles and forwards exact bytes', async () => {
  const f = await started()
  assert.deepEqual(f.calls, ['client-a', 'client-b'])
  const [a, b] = f.children
  assert.equal(a.requests[1].payload.bundle, b.bundle)
  assert.equal(b.requests[1].payload.bundle, a.bundle)
  assert.notEqual(a.requests[1].payload.identityKey, b.requests[1].payload.identityKey)
  assert.deepEqual(await f.coordinator.start(), CLOSED)
  for (const [from, text, type] of [['client-a', '\uFEFFfixture hello 🌎', 3],
    ['client-b', 'fixture reply', 2]]) {
    const result = await f.coordinator.exchange(from, text)
    assert.deepEqual(Object.keys(result).sort(), ['artifactId', 'ciphertextBytes', 'from',
      'nativeType', 'ok', 'to', 'verified'])
    assert.equal(result.ok, true)
    assert.equal(result.verified, true)
    assert.equal(result.nativeType, type)
    const sender = f.child(from)
    const recipient = f.children.find(child => child !== sender)
    const delivery = recipient.requests.at(-1)
    assert.equal(delivery.op, 'receive')
    assert.equal(delivery.payload.type, type)
    assert.equal(f.shared.text.get(delivery.payload.ciphertext), text)
    assert.equal(Buffer.from(delivery.payload.ciphertext, 'base64').length, result.ciphertextBytes)
  }
  const report = await f.coordinator.close()
  assert.equal(report.ok, true)
  assert.equal(report.failure, null)
  assert.equal(report.descendantControl, 'not-established')
  assert.equal(report.unobservedDirectChildren, 0)
  assert.ok(report.children.every(child => child.shutdownAcknowledged && child.exitObserved &&
    child.exitCode === 0 && !child.terminationRequested))
  assert.equal(f.children.reduce((sum, child) => sum + child.kills.length, 0), 0)
  assert.equal(await f.coordinator.close(), report)
  assert.deepEqual(await f.coordinator.exchange('client-a', 'closed'), CLOSED)
  assert.equal(f.clock.jobs.size, 0)
})

test('malformed, duplicate, wrong-channel, wrong-run and out-of-order responses fail the pair', async () => {
  const mutations = [
    response => '{',
    response => response,
    response => JSON.stringify({ ...response, privateKey: 'must not be accepted' }),
    response => JSON.stringify({ ...response, endpoint: 'client-b' }),
    response => JSON.stringify({ ...response, run: '0'.repeat(32) }),
    response => JSON.stringify({ ...response, seq: response.seq - 1 }),
    response => JSON.stringify({ ...response, seq: response.seq + 1 }),
    response => JSON.stringify({ ...response, op: 'receive' }),
    response => JSON.stringify({ ...response, payload: { ...response.payload, type: 1 } }),
    response => JSON.stringify({ ...response, payload: { ...response.payload, ciphertext: 'a===' } }),
  ]
  for (const mutation of mutations) {
    const pending = gate('prepare')
    const f = await started({ 'client-a': pending })
    const result = f.coordinator.exchange('client-a', 'fixture')
    await flush()
    const { child, request } = pending.current
    const response = child.response(request, child.makePayload(request))
    pending.resolve({ wire: mutation(response) })
    await failsClosed(f, result)
    assert.ok(!f.child('client-b').requests.some(item => item.op === 'receive'))
  }
  for (const options of [{ duplicate: true }, { handle: {} }]) {
    const pending = gate('prepare')
    const f = await started({ 'client-a': pending })
    const result = f.coordinator.exchange('client-a', 'fixture')
    await flush()
    pending.resolve(options)
    await failsClosed(f, result)
  }
})

test('open verifies the PID on its owned channel and rejects identical fixture identities', async () => {
  for (const mode of ['pid', 'identity']) {
    const pending = gate('open')
    const f = fixture({ 'client-b': pending })
    const start = f.coordinator.start()
    await flush()
    const { child, request } = pending.current
    const payload = child.makePayload(request)
    if (mode === 'pid') payload.pid = f.child('client-a').pid
    else payload.bundle = f.child('client-a').bundle
    pending.resolve({ payload })
    await failsClosed(f, start)
    assert.ok(!f.children.some(item => item.requests.some(request => request.op === 'pin')))
  }
})

test('unsolicited responses and unexpected child exit, IPC error or disconnect close admission', async () => {
  for (const event of ['unsolicited', 'exit', 'error', 'disconnect']) {
    const f = await started()
    const child = f.child('client-a')
    if (event === 'unsolicited') {
      const request = child.requests.at(-1)
      child.emit('message', encodeResponse(child.response(request, {})))
    } else if (event === 'exit') child.emit('exit', 0, null)
    else if (event === 'error') child.emit('error', new Error('private channel details'))
    else { child.connected = false; child.emit('disconnect') }
    assert.deepEqual(await f.coordinator.exchange('client-a', 'later'), CLOSED)
    const report = await f.coordinator.close()
    assert.equal(report.ok, false)
    if (event === 'exit') assert.equal(child.kills.length, 0, 'already exited handles are never killed')
  }
})

test('endpoint failure and recipient text mismatch never return success or retry encryption', async () => {
  for (const stage of ['prepare', 'receive']) {
    const pending = gate(stage)
    const endpoint = stage === 'prepare' ? 'client-a' : 'client-b'
    const f = await started({ [endpoint]: pending })
    const result = f.coordinator.exchange('client-a', 'fixture')
    await flush()
    pending.resolve(stage === 'prepare' ? { ok: false } : { payload: { text: 'wrong text' } })
    await failsClosed(f, result)
    assert.equal(f.child('client-a').requests.filter(item => item.op === 'prepare').length, 1)
    assert.deepEqual(await f.coordinator.start(), CLOSED)
  }
})

test('a response cannot finish a request until the send callback succeeds', async () => {
  for (const mode of ['success', 'error', 'missing', 'duplicate']) {
    const pending = gate('prepare')
    const f = await started({ 'client-a': pending })
    let settled = false
    const result = f.coordinator.exchange('client-a', 'fixture').then(value => {
      settled = true
      return value
    })
    await flush()
    pending.resolve({ callback: false })
    await flush()
    assert.equal(settled, false)
    assert.ok(!f.child('client-b').requests.some(item => item.op === 'receive'))
    if (mode === 'success') {
      pending.current.callback()
      assert.equal((await result).verified, true)
      assert.equal((await f.coordinator.close()).ok, true)
    } else {
      if (mode === 'error') pending.current.callback(new Error('private callback failure'))
      if (mode === 'duplicate') {
        pending.current.callback()
        pending.current.callback()
      }
      if (mode === 'missing') await f.clock.advance(10000)
      await failsClosed(f, result)
    }
  }
})

test('false send return, throwing send, and timeout are terminal without automatic retry', async () => {
  for (const mode of ['false', 'throw', 'timeout']) {
    const f = await started()
    const child = f.child('client-a')
    if (mode === 'false') child.options.sendFalse = true
    if (mode === 'throw') child.options.sendThrow = true
    if (mode === 'timeout') child.options.onSend = () => true
    const result = f.coordinator.exchange('client-a', 'fixture')
    if (mode === 'timeout') await f.clock.advance(10000)
    await failsClosed(f, result)
    assert.equal(child.requests.filter(item => item.op === 'prepare').length, 1)
  }
})

test('twenty attempt budget includes invalid input and busy refusals without queuing', async () => {
  const invalid = await started()
  const badInputs = ['', '\ud800', 'a'.repeat(1025), 'é'.repeat(513),
    null, {}, new String('fixture'), 42]
  for (let index = 0; index < 20; index += 1) {
    assert.deepEqual(await invalid.coordinator.exchange(index === 0 ? 'wrong-endpoint' : 'client-a',
      badInputs[index % badInputs.length]), { ok: false, code: 'INVALID_REQUEST' })
  }
  assert.deepEqual(await invalid.coordinator.exchange('client-a', 'fixture'), { ok: false, code: 'LIMIT' })
  assert.ok(!invalid.children.some(child => child.requests.some(item => item.op === 'prepare')))
  assert.equal((await invalid.coordinator.close()).ok, true)

  const pending = gate('prepare')
  const busy = await started({ 'client-a': pending })
  const exchange = busy.coordinator.exchange('client-a', 'fixture')
  for (let index = 1; index < 20; index += 1) {
    assert.deepEqual(await busy.coordinator.exchange('client-b', 'concurrent'), { ok: false, code: 'BUSY' })
  }
  assert.deepEqual(await busy.coordinator.exchange('client-a', 'fixture'), { ok: false, code: 'LIMIT' })
  pending.resolve()
  assert.equal((await exchange).ok, true)
  assert.equal(busy.child('client-a').requests.filter(item => item.op === 'prepare').length, 1)
  assert.equal((await busy.coordinator.close()).ok, true)
})

test('twenty directional deliveries consume at most twenty endpoint operations each', async () => {
  const f = await started()
  for (let index = 0; index < 20; index += 1) {
    assert.equal((await f.coordinator.exchange(index % 2 ? 'client-b' : 'client-a', `fixture ${index}`)).ok, true)
  }
  assert.deepEqual(await f.coordinator.exchange('client-a', 'twenty-first'), { ok: false, code: 'LIMIT' })
  for (const child of f.children) {
    assert.equal(child.requests.filter(item => ['prepare', 'receive'].includes(item.op)).length, 20)
  }
  assert.equal((await f.coordinator.close()).ok, true)
  assert.ok(f.children.every(child => child.requests.length === 23))
})

test('close during prepare or receive drains only that request and suppresses every later success', async () => {
  for (const stage of ['prepare', 'receive']) {
    const pending = gate(stage)
    const f = await started({ [stage === 'prepare' ? 'client-a' : 'client-b']: pending })
    const exchange = f.coordinator.exchange('client-a', 'fixture')
    await flush()
    const closing = f.coordinator.close()
    assert.deepEqual(await f.coordinator.exchange('client-b', 'later'), CLOSED)
    await flush()
    assert.ok(!f.children.some(child => child.requests.some(item => item.op === 'shutdown')))
    pending.resolve()
    assert.deepEqual(await exchange, CLOSED)
    assert.equal((await closing).ok, true)
    if (stage === 'prepare') {
      assert.ok(!f.child('client-b').requests.some(item => item.op === 'receive'))
    }
  }
})

test('startup cancellation terminates owned children without opening or shutting down an unassigned peer', async () => {
  const pending = gate('open')
  const f = fixture({ 'client-a': pending })
  const start = f.coordinator.start()
  await flush()
  const closing = f.coordinator.close()
  assert.deepEqual(await start, CLOSED)
  const report = await closing
  assert.equal(report.ok, false)
  assert.equal(report.failure, 'START_CANCELLED')
  assert.equal(f.child('client-b').requests.length, 0)
  assert.ok(f.children.every(child => child.kills.length === 1))
  assert.ok(!f.children.some(child => child.requests.some(item => item.op === 'shutdown')))
  // A late response cannot revive admission or turn the already-observed result into success.
  pending.resolve()
  assert.deepEqual(await f.coordinator.exchange('client-a', 'later'), CLOSED)
})

test('partial launch and duplicate-handle failures retain only known direct ownership', async () => {
  for (const mode of ['throw', 'same-handle', 'same-pid']) {
    const f = fixture({ spawn(endpoint, children, shared) {
      if (endpoint === 'client-b' && mode === 'throw') throw new Error('private spawn error')
      if (endpoint === 'client-b' && mode === 'same-handle') return children[0]
      const child = new ChildDouble(endpoint, shared)
      if (endpoint === 'client-b' && mode === 'same-pid') child.pid = children[0].pid
      children.push(child)
      return child
    } })
    const start = f.coordinator.start()
    await failsClosed(f, start)
    assert.deepEqual(f.calls, ['client-a', 'client-b'])
    assert.ok(f.children.every(child => child.kills.length === 1))
  }
})

test('shutdown acknowledgement and kill acceptance never substitute for observed exit', async () => {
  for (const killAccepted of [true, false]) {
    const options = { exitOnShutdown: false, exitOnKill: false, killAccepted }
    const f = await started({ 'client-a': options, 'client-b': options })
    let finished = false
    const closing = f.coordinator.close().then(value => { finished = true; return value })
    await flush()
    assert.equal(finished, false)
    assert.ok(f.children.every(child => child.requests.at(-1).op === 'shutdown'))
    await f.clock.advance(3000)
    assert.equal(finished, false)
    assert.ok(f.children.every(child => child.kills.length === 1))
    await f.clock.advance(3000)
    const report = await closing
    assert.equal(report.ok, false)
    assert.equal(report.failure, 'EXIT_TIMEOUT')
    assert.equal(report.unobservedDirectChildren, 2)
    assert.ok(report.children.every(child => child.shutdownAcknowledged && !child.exitObserved &&
      child.exitCode === null && child.terminationAccepted === killAccepted))
    assert.equal(report.descendantControl, 'not-established')
    assert.deepEqual(await f.coordinator.exchange('client-a', 'later'), CLOSED)
    assert.equal(f.clock.jobs.size, 0)
  }
})

test('nonzero shutdown exits and lifetime expiry cannot yield clean ownership reports', async () => {
  const abnormal = await started({ 'client-a': { shutdownExitCode: 1 } })
  const report = await abnormal.coordinator.close()
  assert.equal(report.ok, false)
  assert.equal(report.failure, 'CHILD_EXIT')
  assert.equal(report.children[0].exitObserved, true)
  assert.equal(report.children[0].exitCode, 1)

  const expired = await started()
  await expired.clock.advance(120000)
  assert.deepEqual(await expired.coordinator.exchange('client-a', 'later'), CLOSED)
  assert.equal((await expired.coordinator.close()).failure, 'LIFETIME_TIMEOUT')
})

test('close before start creates no children and renderer construction is refused', async () => {
  const f = fixture()
  const report = await f.coordinator.close()
  assert.equal(report.ok, true)
  assert.deepEqual(report.children, [])
  assert.deepEqual(await f.coordinator.start(), CLOSED)
  assert.deepEqual(f.calls, [])
  assert.throws(() => createCoordinator(), { message: 'INVALID_COORDINATOR' })
  const previous = Object.getOwnPropertyDescriptor(process, 'type')
  try {
    Object.defineProperty(process, 'type', { configurable: true, value: 'renderer' })
    assert.throws(() => fixture(), { message: 'INVALID_COORDINATOR' })
  } finally {
    if (previous) Object.defineProperty(process, 'type', previous)
    else delete process.type
  }
})
