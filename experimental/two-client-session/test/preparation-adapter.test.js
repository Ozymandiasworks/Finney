const assert = require('node:assert/strict')
const test = require('node:test')
const { Buffer } = require('node:buffer')
const { createPeerPreparationAdapter } = require('../preparation-adapter')

const ID = 'a'.repeat(64)
const TEXT = 'hello'
const RECORD = { id: ID, type: 3, length: 3 }

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fixture(options = {}) {
  const calls = []
  const bytes = Buffer.from([7, 8, 9])
  let active = 0
  let prematureClose = false
  async function invoke(stage, value, fallback) {
    calls.push(stage)
    active += 1
    try { return await (options[stage] ? options[stage](value) : fallback) }
    finally { active -= 1 }
  }
  function closeEndpoint(name) {
    calls.push(name)
    if (active) prematureClose = true
    if (active || options.closeThrows) throw new Error('private close failure')
  }
  const sender = {
    prepareText(text) { return invoke('prepare', text, { ...RECORD }) },
    readPrepared(id) {
      assert.equal(id, ID)
      return invoke('read', id, { type: 3, bytes })
    },
    close() { closeEndpoint('sender.close') },
  }
  const recipient = {
    receive(packet) { return invoke('receive', packet, TEXT) },
    close() { closeEndpoint('recipient.close') },
  }
  return { adapter: createPeerPreparationAdapter({ sender, recipient }), sender, recipient,
    calls, bytes, prematureClose: () => prematureClose }
}

async function refused(promise, code) {
  assert.deepEqual(await promise, { ok: false, code })
}

async function remainsClosed(f) {
  const before = [...f.calls]
  await refused(f.adapter.prepare(TEXT), 'CLOSED')
  await refused(f.adapter.prepare(''), 'CLOSED')
  assert.doesNotThrow(() => f.adapter.close())
  assert.deepEqual(f.calls, before)
  assert.equal(f.prematureClose(), false)
}

test('peer preparation exposes verified metadata and permanently closes ambiguous pairs', { timeout: 10000 }, async () => {
  assert.throws(() => createPeerPreparationAdapter(), { code: 'INVALID_REQUEST' })
  const shared = { prepareText() {}, readPrepared() {}, receive() {}, close() {} }
  assert.throws(() => createPeerPreparationAdapter({ sender: shared, recipient: shared }),
    { code: 'INVALID_REQUEST' })

  const originalType = Object.getOwnPropertyDescriptor(process, 'type')
  try {
    Object.defineProperty(process, 'type', { configurable: true, value: 'renderer' })
    assert.throws(() => fixture(), { code: 'INVALID_REQUEST' })
    Object.defineProperty(process, 'type', { configurable: true, value: 'browser' })
    fixture().adapter.close()
  } finally {
    if (originalType) Object.defineProperty(process, 'type', originalType)
    else delete process.type
  }

  const success = fixture({ receive(packet) {
    assert.deepEqual(Object.keys(packet).sort(), ['bytes', 'type'])
    assert.equal(packet.type, 3)
    assert.notEqual(packet.bytes, success.bytes)
    assert.deepEqual([...packet.bytes], [7, 8, 9])
    success.bytes[0] = 0
    assert.equal(packet.bytes[0], 7)
    packet.bytes[1] = 0
    assert.equal(success.bytes[1], 8)
    return TEXT
  } })
  assert.equal(Object.isFrozen(success.adapter), true)
  assert.deepEqual(Object.keys(success.adapter).sort(), ['close', 'prepare'])
  assert.deepEqual(await success.adapter.prepare(TEXT),
    { ok: true, artifactId: ID, ciphertextBytes: 3, verified: true })
  assert.deepEqual(success.calls, ['prepare', 'read', 'receive'])
  success.adapter.close()
  assert.deepEqual(success.calls, ['prepare', 'read', 'receive', 'sender.close', 'recipient.close'])
  await remainsClosed(success)

  for (const text of ['a'.repeat(1024), '\u00e9'.repeat(512), '\u{1f30e}'.repeat(256), '\ufeffhello']) {
    const f = fixture({ receive: () => text })
    assert.equal((await f.adapter.prepare(text)).verified, true)
    f.adapter.close()
  }
  const invalid = fixture()
  const badInputs = ['', undefined, null, 1, {}, new String(TEXT), '\ud800', '\udc00',
    'a\ud800b', 'a'.repeat(1025), '\u00e9'.repeat(513), '\u{1f30e}'.repeat(257)]
  for (const value of badInputs) await refused(invalid.adapter.prepare(value), 'INVALID_REQUEST')
  assert.deepEqual(invalid.calls, [])
  assert.equal((await invalid.adapter.prepare(TEXT)).verified, true)
  for (let attempt = badInputs.length + 1; attempt < 20; attempt += 1) {
    await refused(invalid.adapter.prepare(''), 'INVALID_REQUEST')
  }
  const afterBudget = [...invalid.calls]
  await refused(invalid.adapter.prepare(TEXT), 'LIMIT')
  await refused(invalid.adapter.prepare(''), 'LIMIT')
  assert.deepEqual(invalid.calls, afterBudget)
  invalid.adapter.close()

  const faults = [
    { prepare: () => { throw new Error('private prepare failure') } },
    { read: () => { throw new Error('private read failure') } },
    { receive: () => { throw new Error('private receive failure') } },
    ...[null, [], { ...RECORD, id: 'A'.repeat(64) }, { ...RECORD, id: 'a'.repeat(63) },
      { ...RECORD, type: 1 }, { ...RECORD, length: 0 }, { ...RECORD, length: 1.5 },
      { ...RECORD, length: 1024 * 1024 + 1 }].map(record => ({ prepare: () => record })),
    ...[null, [], { type: 2, bytes: Buffer.from([7, 8, 9]) },
      { type: 3, bytes: [7, 8, 9] }, { type: 3, bytes: new Uint8Array(0) },
      { type: 3, bytes: new Uint8Array(2) },
      { type: 3, bytes: new Uint8Array(1024 * 1024 + 1) },
      { type: 3, bytes: new Uint8Array(new SharedArrayBuffer(3)) }]
      .map(packet => ({ read: () => packet })),
    ...['different', new String(TEXT), { text: TEXT }, null].map(text => ({ receive: () => text })),
  ]
  for (const options of faults) {
    const f = fixture(options)
    await refused(f.adapter.prepare(TEXT), 'CLOSED')
    const stages = options.prepare ? ['prepare'] : options.read ? ['prepare', 'read'] :
      ['prepare', 'read', 'receive']
    assert.deepEqual(f.calls, [...stages, 'sender.close', 'recipient.close'])
    await remainsClosed(f)
  }

  const whisper = fixture({ prepare: () => ({ ...RECORD, type: 2 }),
    read: () => ({ type: 2, bytes: new Uint8Array([7, 8, 9]) }) })
  assert.equal((await whisper.adapter.prepare(TEXT)).verified, true)
  whisper.adapter.close()

  const busyGate = deferred()
  const busy = fixture({ prepare: () => busyGate.promise })
  const pending = busy.adapter.prepare(TEXT)
  for (let attempt = 1; attempt < 20; attempt += 1) {
    await refused(busy.adapter.prepare(attempt === 1 ? '' : TEXT), 'BUSY')
  }
  await refused(busy.adapter.prepare(TEXT), 'LIMIT')
  assert.deepEqual(busy.calls, ['prepare'])
  busyGate.resolve({ ...RECORD })
  assert.equal((await pending).verified, true)
  const completed = [...busy.calls]
  await refused(busy.adapter.prepare(TEXT), 'LIMIT')
  assert.deepEqual(busy.calls, completed)
  busy.adapter.close()

  for (const stage of ['prepare', 'read', 'receive']) {
    for (const rejectStage of [false, true]) {
      const gate = deferred()
      const entered = deferred()
      const f = fixture({ [stage]: () => { entered.resolve(); return gate.promise }, closeThrows: true })
      const operation = f.adapter.prepare(TEXT)
      const rejection = refused(operation, 'CLOSED')
      await entered.promise
      const stages = [...f.calls]
      assert.doesNotThrow(() => f.adapter.close())
      assert.doesNotThrow(() => f.adapter.close())
      await refused(f.adapter.prepare(TEXT), 'CLOSED')
      assert.deepEqual(f.calls, stages)
      if (rejectStage) gate.reject(new Error('private pending failure'))
      else gate.resolve(stage === 'prepare' ? { ...RECORD } :
        stage === 'read' ? { type: 3, bytes: f.bytes } : TEXT)
      await rejection
      assert.deepEqual(f.calls, [...stages, 'sender.close', 'recipient.close'])
      await remainsClosed(f)
    }
  }

  const throwingClose = fixture({ closeThrows: true })
  assert.doesNotThrow(() => throwingClose.adapter.close())
  assert.deepEqual(throwingClose.calls, ['sender.close', 'recipient.close'])
  await remainsClosed(throwingClose)
})
