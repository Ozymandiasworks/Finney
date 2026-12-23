'use strict'

// In-memory process doubles only; this module never launches a process.
const { EventEmitter } = require('node:events')
const { createCoordinator } = require('../coordinator')
const { parseRequest, encodeResponse, publicBundleString } = require('../protocol')

const RUN = '1234567890abcdef'.repeat(2)

async function flush() {
  for (let index = 0; index < 40; index += 1) await Promise.resolve()
}

class Clock {
  constructor() { this.now = 0; this.next = 0; this.jobs = new Map() }
  set = (callback, milliseconds) => {
    const id = ++this.next
    this.jobs.set(id, { at: this.now + milliseconds, callback })
    return id
  }
  clear = id => { this.jobs.delete(id) }
  async advance(milliseconds) {
    const target = this.now + milliseconds
    while (true) {
      const next = [...this.jobs.entries()].filter(([, job]) => job.at <= target)
        .sort((left, right) => left[1].at - right[1].at || left[0] - right[0])[0]
      if (!next) break
      const [id, job] = next
      this.now = job.at
      this.jobs.delete(id)
      job.callback()
      await flush()
    }
    this.now = target
    await flush()
  }
}

function bundle(seed) {
  return publicBundleString({
    registrationId: seed,
    deviceId: 1,
    identityKey: Buffer.alloc(33, seed),
    preKey: { id: 1, publicKey: Buffer.alloc(33, seed + 1) },
    signedPreKey: { id: 2, publicKey: Buffer.alloc(33, seed + 2),
      signature: Buffer.alloc(64, seed + 3) },
    kyberPreKey: { id: 3, publicKey: Buffer.alloc(1569, seed + 4),
      signature: Buffer.alloc(64, seed + 5) },
  })
}

class ChildDouble extends EventEmitter {
  constructor(endpoint, shared, options = {}) {
    super()
    this.endpoint = endpoint
    this.pid = endpoint === 'client-a' ? 1234567 : 1234568
    this.connected = true
    this.shared = shared
    this.options = options
    this.requests = []
    this.kills = []
    this.disconnects = 0
    this.phase = 'new'
    this.sequence = 0
    this.bundle = bundle(endpoint === 'client-a' ? 1 : 11)
  }

  response(request, payload, ok = true) {
    const common = { v: 1, run: request.run, endpoint: request.endpoint,
      seq: request.seq, op: request.op, ok }
    return ok ? { ...common, payload } : { ...common, code: 'ENDPOINT_FAILED' }
  }

  makePayload(request) {
    if (request.op === 'open') return { bundle: this.bundle, pid: this.pid }
    if (request.op === 'prepare') {
      this.shared.serial += 1
      const bytes = Buffer.from(`double-ciphertext-${this.shared.serial}`)
      const ciphertext = bytes.toString('base64')
      this.shared.text.set(ciphertext, request.payload.text)
      return { id: this.shared.serial.toString(16).padStart(64, '0'),
        type: this.endpoint === 'client-a' ? 3 : 2, length: bytes.length, ciphertext }
    }
    if (request.op === 'receive') return {
      text: this.shared.text.get(request.payload.ciphertext) || 'unknown double packet',
    }
    return {}
  }

  reply(request, callback, options = {}) {
    this.sequence = request.seq
    if (options.ok !== false) {
      if (request.op === 'open') this.phase = 'unbound'
      if (request.op === 'pin') this.phase = 'ready'
      if (request.op === 'shutdown') this.phase = 'closing'
    }
    const payload = options.payload === undefined ? this.makePayload(request) : options.payload
    let response = this.response(request, payload, options.ok !== false)
    if (options.transform) response = options.transform(response)
    const wire = options.wire === undefined ? encodeResponse(response) : options.wire
    if (options.callback !== false) callback(options.callbackError)
    this.emit('message', wire, options.handle)
    if (options.duplicate) this.emit('message', wire)
    if (request.op === 'shutdown' && options.ok !== false && this.options.exitOnShutdown !== false) {
      this.connected = false
      this.emit('disconnect')
      this.emit('exit', this.options.shutdownExitCode ?? 0, null)
    }
  }

  send(wire, callback) {
    const request = parseRequest(wire)
    this.requests.push(request)
    if (this.options.onSend && this.options.onSend(this, request, callback) === true) return true
    if (this.options.sendThrow) throw new Error('private send error')
    if (this.options.sendFalse) return false
    queueMicrotask(() => {
      const valid = request.seq === this.sequence + 1 &&
        (this.phase === 'new' ? request.op === 'open' :
          this.phase === 'unbound' ? ['pin', 'shutdown'].includes(request.op) :
            this.phase === 'ready' && ['prepare', 'receive', 'shutdown'].includes(request.op))
      this.sequence = request.seq
      if (!valid) { this.reply(request, callback, { ok: false }); return }
      if (request.op === 'open') this.phase = 'unbound'
      if (request.op === 'pin') this.phase = 'ready'
      if (request.op === 'shutdown') this.phase = 'closing'
      this.reply(request, callback)
    })
    return true
  }

  disconnect() {
    this.disconnects += 1
    if (this.connected) { this.connected = false; this.emit('disconnect') }
  }

  kill(signal) {
    this.kills.push(signal)
    if (this.options.exitOnKill !== false) queueMicrotask(() => this.emit('exit', null, signal))
    return this.options.killAccepted !== false
  }
}

function fixture(options = {}) {
  const clock = new Clock()
  const shared = { serial: 0, text: new Map() }
  const calls = []
  const children = []
  const coordinator = createCoordinator({ run: RUN, setTimer: clock.set, clearTimer: clock.clear,
    spawnChild(endpoint) {
      calls.push(endpoint)
      if (options.spawn) return options.spawn(endpoint, children, shared)
      const child = new ChildDouble(endpoint, shared, options[endpoint] || {})
      children.push(child)
      return child
    },
  })
  return { coordinator, clock, calls, children, shared,
    child(endpoint) { return children.find(value => value.endpoint === endpoint) } }
}

module.exports = { RUN, Clock, ChildDouble, fixture, flush }
