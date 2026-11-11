'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const p = require('../protocol')
const { bundle, request, TEXT } = require('./worker-helpers')

const invalid = action => assert.throws(action, { code: 'INVALID_MESSAGE' })

test('wire schemas expose only bounded public bundles, ciphertext, fixture text and metadata', () => {
  const publicBundle = p.publicBundleString({ ...bundle(1), privateKey: 'MUST_NOT_LEAVE' })
  assert.equal(publicBundle.includes('MUST_NOT_LEAVE'), false)
  assert.deepEqual(p.parseBundle(publicBundle), bundle(1))
  for (const [op, payload] of [
    ['open', {}], ['pin', { peer: 'client-b', bundle: publicBundle,
      identityKey: bundle(1).identityKey.toString('base64') }],
    ['prepare', { text: TEXT }], ['receive', { type: 3, ciphertext: 'YWJj' }], ['shutdown', {}],
  ]) {
    const message = request(1, op, payload)
    assert.deepEqual(p.parseRequest(p.encodeRequest(message)), message)
  }
  for (const [op, payload] of [
    ['open', { bundle: publicBundle, pid: 1234 }], ['pin', {}],
    ['prepare', { id: 'a'.repeat(64), type: 2, length: 3, ciphertext: 'YWJj' }],
    ['receive', { text: TEXT }], ['shutdown', {}],
  ]) {
    const message = { ...request(1, op, payload), ok: true }
    assert.deepEqual(p.parseResponse(p.encodeResponse(message)), message)
  }
  const error = { v: 1, run: 'a'.repeat(32), endpoint: 'client-a', seq: 3,
    op: 'prepare', ok: false, code: 'ENDPOINT_FAILED' }
  assert.deepEqual(p.parseResponse(p.encodeResponse(error)), error)
  invalid(() => p.encodeResponse({ ...error, code: 'SECRET_NATIVE_EXCEPTION' }))
  invalid(() => p.encodeResponse({ ...error, stack: 'SECRET_STACK' }))
})

test('malformed, duplicate-key, extra-field, wrong-shape and noncanonical messages are refused', () => {
  const good = p.encodeRequest(request(1, 'open', {}))
  for (const wire of [undefined, {}, Buffer.from(good), '', '{', ' ' + good,
    good.replace('"v":1', '"v":1,"v":1'), good.replace('"v":1', '"v":1.0'),
    good.replace('"payload":{}', '"payload":{"privateKey":"secret"}'),
    'x'.repeat(p.MAX_WIRE_BYTES + 1)]) invalid(() => p.parseRequest(wire))
  for (const changes of [
    { v: 2 }, { run: 'A'.repeat(32) }, { run: 'a'.repeat(31) }, { endpoint: 'client-c' },
    { seq: 0 }, { seq: 24 }, { seq: 1.5 }, { op: 'export-session' },
    { payload: [] }, { sessionRecord: 'secret' },
  ]) invalid(() => p.encodeRequest({ ...request(1, 'open', {}), ...changes }))
  const accessor = request(1, 'open', {})
  Object.defineProperty(accessor, 'run', { get() { throw new Error('must not evaluate') } })
  invalid(() => p.encodeRequest(accessor))
  const hidden = request(1, 'open', {})
  Object.defineProperty(hidden, 'secret', { value: 'private' })
  invalid(() => p.encodeRequest(hidden))
  invalid(() => p.encodeRequest({ ...request(1, 'open', {}), [Symbol('private')]: 1 }))
})

test('text, public pins and base64 have exact bounds and canonical representations', () => {
  for (const value of ['a'.repeat(1024), '\u00e9'.repeat(512), '\u{1f30e}'.repeat(256), TEXT]) {
    assert.equal(p.validateText(value), true)
  }
  for (const value of ['', null, {}, new String('a'), '\ud800', '\udc00', 'a'.repeat(1025),
    '\u00e9'.repeat(513), '\u{1f30e}'.repeat(257)]) invalid(() => p.validateText(value))
  assert.equal(p.base64Bytes('YQ==').toString(), 'a')
  for (const value of ['', 'YQ', 'YQ===', 'YQ==\n', 'YQ-_', '$$$$', 1]) {
    invalid(() => p.base64Bytes(value))
  }
  invalid(() => p.base64Bytes('YQ==', 2, 2))
  const good = p.publicBundleString(bundle(1))
  for (const value of [good + ' ', good.replace('"kind":', '"privateKey":"secret","kind":'),
    good.replace('"version":1', '"version":1,"version":1'), 'x'.repeat(4097)]) {
    invalid(() => p.parseBundle(value))
  }
  invalid(() => p.encodeRequest(request(2, 'pin', { peer: 'client-b', bundle: good,
    identityKey: bundle(2).identityKey.toString('base64') })))
  invalid(() => p.encodeRequest(request(2, 'pin', { peer: 'client-a', bundle: good,
    identityKey: bundle(1).identityKey.toString('base64') })))
})

test('maximum ciphertext roundtrips exactly and oversize or inconsistent records are refused', () => {
  const bytes = Buffer.alloc(p.MAX_CIPHERTEXT_BYTES, 0x9d)
  const ciphertext = bytes.toString('base64')
  const wire = p.encodeRequest(request(3, 'receive', { type: 3, ciphertext }))
  assert.ok(Buffer.byteLength(wire) <= p.MAX_WIRE_BYTES)
  assert.deepEqual(p.base64Bytes(p.parseRequest(wire).payload.ciphertext), bytes)
  invalid(() => p.encodeRequest(request(3, 'receive', { type: 3,
    ciphertext: Buffer.alloc(p.MAX_CIPHERTEXT_BYTES + 1).toString('base64') })))
  for (const changes of [{ id: 'A'.repeat(64) }, { type: 1 }, { length: 4 },
    { length: 0 }, { ciphertext: 'YQ' }, { privateState: 'secret' }]) {
    invalid(() => p.encodeResponse({ ...request(3, 'prepare', {
      id: 'a'.repeat(64), type: 3, length: 3, ciphertext: 'YWJj', ...changes,
    }), ok: true }))
  }
})
