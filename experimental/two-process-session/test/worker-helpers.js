'use strict'

const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const protocol = require('../protocol')
const { createWorker } = require('../worker')

const RUN = 'a'.repeat(32)
const TEXT = '\ufeffFixture hello \u{1f30e}'
const CIPHERTEXT = Buffer.from([7, 8, 9])
const RECORD = Object.freeze({ id: 'b'.repeat(64), type: 3, length: CIPHERTEXT.length })

function bundle(value = 1) {
  return { registrationId: value, deviceId: 1, identityKey: Buffer.alloc(33, value),
    preKey: { id: 1, publicKey: Buffer.alloc(33, value) },
    signedPreKey: { id: 2, publicKey: Buffer.alloc(33, value), signature: Buffer.alloc(64, value) },
    kyberPreKey: { id: 3, publicKey: Buffer.alloc(1569, value), signature: Buffer.alloc(64, value) } }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function fakeClock() {
  let now = 0
  let sequence = 0
  const jobs = new Map()
  return {
    set(callback, delay) {
      const id = ++sequence
      jobs.set(id, { callback, due: now + delay })
      return id
    },
    clear(id) { jobs.delete(id) },
    advance(duration) {
      const end = now + duration
      for (let count = 0; count < 1000; count += 1) {
        const next = [...jobs].filter(([, job]) => job.due <= end)
          .sort((a, b) => a[1].due - b[1].due || a[0] - b[0])[0]
        if (!next) { now = end; return }
        const [id, job] = next
        now = job.due
        jobs.delete(id)
        job.callback()
      }
      throw new Error('fake timer loop')
    },
    get size() { return jobs.size },
  }
}

function flush() { return new Promise(resolve => setImmediate(resolve)) }

function request(seq, op, payload, changes = {}) {
  return { v: 1, run: RUN, endpoint: 'client-a', seq, op, payload, ...changes }
}

function fixture(hooks = {}) {
  const clock = fakeClock()
  const channel = new EventEmitter()
  channel.connected = true
  channel.mode = 'normal'
  const sent = []
  const callbacks = []
  const calls = []
  const args = []
  const stops = []
  let active = 0
  let prematureClose = false
  channel.send = (wire, callback) => {
    sent.push(wire)
    callbacks.push(callback)
    if (channel.mode === 'throw') throw new Error('SECRET_TRANSPORT_FAILURE')
    if (channel.mode !== 'no-callback') {
      const mode = channel.mode
      queueMicrotask(() => {
        callback(mode === 'callback-error' ? new Error('SECRET_TRANSPORT_FAILURE') : null)
        if (mode === 'double-callback') callback(null)
      })
    }
    return channel.mode !== 'false'
  }
  async function invoke(stage, value, fallback) {
    calls.push(stage)
    args.push({ stage, value })
    active += 1
    try { return await (hooks[stage] ? hooks[stage](value) : fallback) }
    finally { active -= 1 }
  }
  const endpoint = {
    privateState: 'SECRET_PRIVATE_STATE_NEVER_SERIALIZE',
    publicBundle: { ...bundle(1), privateKey: 'SECRET_PRIVATE_KEY_NEVER_SERIALIZE' },
    bindPeer(options) { return invoke('pin', options, undefined) },
    prepareText(text) { return invoke('prepare', text, { ...RECORD }) },
    readPrepared(id) { return invoke('read', id, { type: RECORD.type, bytes: Buffer.from(CIPHERTEXT) }) },
    receive(packet) { return invoke('receive', packet, TEXT) },
    close() {
      calls.push('close')
      if (active) { prematureClose = true; throw new Error('busy endpoint') }
      if (hooks.close) hooks.close()
    },
  }
  const worker = createWorker({ channel, pid: 1212,
    createEndpoint: options => invoke('factory', options, endpoint),
    setTimer: clock.set, clearTimer: clock.clear,
    onStop: value => stops.push(value) })
  return {
    worker, channel, clock, hooks, sent, callbacks, calls, args, endpoint, stops,
    prematureClose: () => prematureClose,
    responses: () => sent.map(protocol.parseResponse),
    emit(seq, op, payload, changes) {
      channel.emit('message', protocol.encodeRequest(request(seq, op, payload, changes)))
    },
    async open() {
      this.emit(1, 'open', {})
      await flush()
      assert.equal(this.responses().at(-1).ok, true)
    },
    async bind() {
      await this.open()
      const peer = bundle(2)
      this.emit(2, 'pin', { peer: 'client-b', bundle: protocol.publicBundleString(peer),
        identityKey: peer.identityKey.toString('base64') })
      await flush()
      assert.equal(this.responses().at(-1).ok, true)
    },
  }
}

module.exports = { RUN, TEXT, CIPHERTEXT, RECORD, bundle, deferred, fakeClock, flush, request, fixture }
