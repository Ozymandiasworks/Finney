'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const p = require('../protocol')
const { TEXT, CIPHERTEXT, RECORD, bundle, deferred, flush, request, fixture } = require('./worker-helpers')

function terminal(f) {
  assert.equal(f.stops.length, 1)
  assert.equal(f.stops[0].normal, false)
  assert.equal(f.prematureClose(), false)
  assert.equal(f.clock.size, 0)
}

test('one endpoint is provisioned, public fixture pin is bound, committed bytes are reopened, shutdown stops once', async () => {
  const f = fixture()
  await f.bind()
  assert.deepEqual(f.calls, ['factory', 'pin'])
  assert.deepEqual(f.args[0].value, { endpoint: 'client-a', run: 'a'.repeat(32),
    address: `two-process-${'a'.repeat(32)}-client-a` })
  assert.equal(f.args[1].value.address, `two-process-${'a'.repeat(32)}-client-b`)
  assert.deepEqual(f.args[1].value.expectedIdentityKey, bundle(2).identityKey)
  f.emit(3, 'prepare', { text: TEXT })
  await flush()
  assert.deepEqual(f.calls, ['factory', 'pin', 'prepare', 'read'])
  assert.equal(f.args[3].value, RECORD.id)
  assert.deepEqual(f.responses().at(-1).payload, { ...RECORD, ciphertext: CIPHERTEXT.toString('base64') })
  f.emit(4, 'receive', { type: 3, ciphertext: CIPHERTEXT.toString('base64') })
  await flush()
  assert.deepEqual(f.responses().at(-1).payload, { text: TEXT })
  assert.deepEqual(f.args.at(-1).value.bytes, CIPHERTEXT)
  f.emit(5, 'shutdown', {})
  await flush()
  assert.deepEqual(f.stops, [{ normal: true, code: 'SHUTDOWN' }])
  assert.deepEqual(f.responses().at(-1).payload, {})
  assert.equal(f.calls.filter(value => value === 'factory').length, 1)
  assert.equal(f.calls.filter(value => value === 'close').length, 1)
  assert.equal(f.sent.join('').includes('SECRET_'), false)
  assert.equal(f.clock.size, 0)
  f.worker.close()
  f.channel.emit('disconnect')
  f.emit(6, 'prepare', { text: TEXT })
  await flush()
  assert.equal(f.stops.length, 1)
  assert.equal(f.sent.length, 5)
})

test('malformed, duplicated, out-of-order, wrong-run/endpoint and unexpected-handle requests seal admission', async () => {
  const badMessages = [
    'bad-json',
    JSON.stringify({ ...request(3, 'prepare', { text: TEXT }), privateState: 'secret' }),
    p.encodeRequest(request(2, 'prepare', { text: TEXT })),
    p.encodeRequest(request(4, 'prepare', { text: TEXT })),
    p.encodeRequest(request(3, 'prepare', { text: TEXT }, { endpoint: 'client-b' })),
    p.encodeRequest(request(3, 'prepare', { text: TEXT }, { run: 'c'.repeat(32) })),
    p.encodeRequest(request(3, 'open', {})),
    p.encodeRequest(request(3, 'pin', { peer: 'client-b', bundle: p.publicBundleString(bundle(2)),
      identityKey: bundle(2).identityKey.toString('base64') })),
  ]
  for (const wire of badMessages) {
    const f = fixture()
    await f.bind()
    f.channel.emit('message', wire)
    await flush()
    terminal(f)
    assert.deepEqual(f.calls, ['factory', 'pin', 'close'])
    assert.equal(f.sent.length, 2)
  }
  const withHandle = fixture()
  await withHandle.bind()
  withHandle.channel.emit('message', p.encodeRequest(request(3, 'prepare', { text: TEXT })), {})
  terminal(withHandle)
  const wrongPin = fixture()
  await wrongPin.open()
  wrongPin.channel.emit('message', JSON.stringify(request(2, 'pin', {
    peer: 'client-b', bundle: p.publicBundleString(bundle(2)), identityKey: bundle(1).identityKey.toString('base64'),
  })))
  terminal(wrongPin)
  assert.deepEqual(wrongPin.calls, ['factory', 'close'])
})

test('overlap aborts the pending command, invokes no second encryption and closes only after settlement', async () => {
  const gate = deferred()
  const f = fixture({ prepare: () => gate.promise })
  await f.bind()
  f.emit(3, 'prepare', { text: TEXT })
  await flush()
  f.emit(4, 'prepare', { text: TEXT })
  terminal(f)
  assert.deepEqual(f.calls, ['factory', 'pin', 'prepare'])
  gate.resolve({ ...RECORD })
  await flush()
  assert.deepEqual(f.calls, ['factory', 'pin', 'prepare', 'close'])
  assert.equal(f.sent.length, 2)
})

test('timeout or explicit close during each pending endpoint stage suppresses subsequent IPC and defers close', async () => {
  for (const stage of ['factory', 'pin', 'prepare', 'read', 'receive']) {
    for (const reason of ['timeout', 'close', 'disconnect']) {
      const gate = deferred()
      const hooks = {}
      const f = fixture(hooks)
      if (stage !== 'factory') await f.open()
      if (!['factory', 'pin'].includes(stage)) {
        f.emit(2, 'pin', { peer: 'client-b', bundle: p.publicBundleString(bundle(2)),
          identityKey: bundle(2).identityKey.toString('base64') })
        await flush()
      }
      hooks[stage] = () => gate.promise
      if (stage === 'factory') f.emit(1, 'open', {})
      else if (stage === 'pin') f.emit(2, 'pin', { peer: 'client-b', bundle: p.publicBundleString(bundle(2)),
        identityKey: bundle(2).identityKey.toString('base64') })
      else if (stage === 'receive') f.emit(3, 'receive', { type: 3, ciphertext: CIPHERTEXT.toString('base64') })
      else f.emit(3, 'prepare', { text: TEXT })
      await flush()
      assert.equal(f.calls.at(-1), stage)
      const responsesBefore = f.sent.length
      if (reason === 'timeout') f.clock.advance(p.OPERATION_TIMEOUT_MS)
      else if (reason === 'close') f.worker.close()
      else f.channel.emit('disconnect')
      terminal(f)
      assert.equal(f.calls.includes('close'), false)
      gate.resolve(stage === 'factory' ? f.endpoint : stage === 'prepare' ? { ...RECORD } :
        stage === 'read' ? { type: 3, bytes: CIPHERTEXT } : stage === 'receive' ? TEXT : undefined)
      await flush()
      assert.equal(f.sent.length, responsesBefore)
      assert.equal(f.calls.at(-1), 'close')
      assert.equal(f.calls.filter(value => value === 'close').length, 1)
      assert.equal(f.prematureClose(), false)
      if (stage === 'prepare') assert.equal(f.calls.includes('read'), false)
    }
  }
})

test('prepare/reopen/receive failures and invalid endpoint results are terminal, fixed errors reveal no private detail', async () => {
  const failures = [
    ['prepare', () => { throw new Error('SECRET_NATIVE_SESSION_RECORD') }],
    ['read', () => { throw new Error('SECRET_ARTIFACT_FAILURE') }],
    ['receive', () => { throw new Error('SECRET_RECEIVE_FAILURE') }],
    ['prepare', () => ({ ...RECORD, type: 1 })],
    ['prepare', () => ({ ...RECORD, sessionRecord: 'SECRET_STATE' })],
    ['read', () => ({ type: 2, bytes: CIPHERTEXT })],
    ['read', () => ({ type: 3, bytes: Buffer.alloc(2) })],
    ['read', () => ({ type: 3, bytes: new Uint8Array(new SharedArrayBuffer(3)) })],
    ['receive', () => new String(TEXT)],
  ]
  for (const [stage, implementation] of failures) {
    const f = fixture({ [stage]: implementation })
    await f.bind()
    if (stage === 'receive') f.emit(3, 'receive', { type: 3, ciphertext: CIPHERTEXT.toString('base64') })
    else f.emit(3, 'prepare', { text: TEXT })
    await flush()
    terminal(f)
    const response = f.responses().at(-1)
    // Invalid receive text is rejected while encoding and produces no response.
    if (stage !== 'receive' || implementation !== failures.at(-1)[1]) {
      assert.equal(response.ok, false)
      assert.equal(response.code, 'ENDPOINT_FAILED')
    }
    assert.equal(f.sent.join('').includes('SECRET_'), false)
    const calls = [...f.calls]
    f.emit(4, 'prepare', { text: TEXT })
    await flush()
    assert.deepEqual(f.calls, calls)
    assert.equal(f.calls.filter(value => value === 'close').length, 1)
  }
})

test('IPC false/throw/error/missing/double callbacks close without retries; shutdown stop waits for its send callback', async () => {
  for (const mode of ['false', 'throw', 'callback-error', 'no-callback', 'double-callback']) {
    const f = fixture()
    await f.bind()
    f.channel.mode = mode
    f.emit(3, 'prepare', { text: TEXT })
    await flush()
    if (mode === 'no-callback') {
      assert.equal(f.stops.length, 0)
      f.clock.advance(p.SEND_TIMEOUT_MS)
    }
    terminal(f)
    assert.equal(f.sent.length, 3)
    assert.equal(f.calls.filter(value => value === 'prepare').length, 1)
    assert.equal(f.calls.filter(value => value === 'read').length, 1)
  }
  const shutdown = fixture()
  await shutdown.bind()
  shutdown.channel.mode = 'no-callback'
  shutdown.emit(3, 'shutdown', {})
  await flush()
  assert.equal(shutdown.calls.at(-1), 'close')
  assert.equal(shutdown.stops.length, 0)
  shutdown.callbacks.at(-1)(null)
  assert.deepEqual(shutdown.stops, [{ normal: true, code: 'SHUTDOWN' }])
  // This is a worker stop callback only. No real process termination is asserted.
})

test('twenty combined operations permit only shutdown; idle and lifespan watchdogs remain bounded', async () => {
  const f = fixture()
  await f.bind()
  for (let count = 0; count < 20; count += 1) {
    f.emit(count + 3, count % 2 ? 'receive' : 'prepare', count % 2 ?
      { type: 3, ciphertext: CIPHERTEXT.toString('base64') } : { text: TEXT })
    await flush()
    assert.equal(f.responses().at(-1).ok, true)
  }
  f.emit(23, 'shutdown', {})
  await flush()
  assert.deepEqual(f.stops, [{ normal: true, code: 'SHUTDOWN' }])
  const exceeded = fixture()
  await exceeded.bind()
  for (let count = 0; count < 20; count += 1) {
    exceeded.emit(count + 3, 'prepare', { text: TEXT })
    await flush()
  }
  exceeded.emit(23, 'prepare', { text: TEXT })
  terminal(exceeded)
  assert.equal(exceeded.calls.filter(value => value === 'prepare').length, 20)
  assert.equal(exceeded.sent.length, 22)
  const idle = fixture()
  idle.clock.advance(p.IDLE_TIMEOUT_MS)
  terminal(idle)
  assert.deepEqual(idle.calls, [])
  const lifetime = fixture()
  await lifetime.bind()
  for (let count = 0; count < 4; count += 1) {
    lifetime.clock.advance(29000)
    lifetime.emit(count + 3, 'prepare', { text: TEXT })
    await flush()
    assert.equal(lifetime.stops.length, 0)
  }
  lifetime.clock.advance(4000)
  terminal(lifetime)
  assert.equal(lifetime.stops[0].code, 'TIMEOUT')
})
