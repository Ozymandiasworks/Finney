'use strict'

const {
  MAX_EXCHANGES, MAX_REQUESTS, MAX_CIPHERTEXT_BYTES,
  OPERATION_TIMEOUT_MS, SEND_TIMEOUT_MS, IDLE_TIMEOUT_MS, LIFETIME_MS,
  parseRequest, encodeResponse, parseBundle, publicBundleString, base64Bytes,
} = require('./protocol')

// Pure service core. Only child-entry.cjs supplies a real process/native endpoint.
// The factory's bindPeer facade converts its address string into ProtocolAddress.
function createWorker({ channel, createEndpoint, pid, setTimer = setTimeout,
  clearTimer = clearTimeout, onStop, onStopOrigin } = {}) {
  if (!channel || typeof channel.on !== 'function' || typeof channel.send !== 'function' ||
      typeof createEndpoint !== 'function' || typeof onStop !== 'function' ||
      (onStopOrigin !== undefined && typeof onStopOrigin !== 'function') ||
      !Number.isSafeInteger(pid) || pid < 1 || pid > 0xffffffff) {
    throw new Error('INVALID_WORKER')
  }

  let phase = 'new'
  let identity = null
  let nextSequence = 1
  let operations = 0
  let endpoint = null
  let endpointBusy = false
  let pending = false
  let stopped = false
  let idleTimer
  let operationTimer
  let sendTimer
  let lifetimeTimer

  function clear(name) { if (name !== undefined) clearTimer(name) }

  function release() {
    if (endpointBusy || !endpoint) return true
    const owned = endpoint
    endpoint = null
    try { owned.close(); return true } catch (_) { return false }
  }

  function stop(normal, code, origin = 'OTHER') {
    if (stopped) return
    stopped = true
    phase = 'closed'
    clear(idleTimer)
    clear(operationTimer)
    clear(sendTimer)
    clear(lifetimeTimer)
    // Never invoke close while create/bind/prepare/read/receive is unresolved.
    // Production may exit immediately on failure; this does not promise a graceful
    // endpoint close or deterministic zeroization after a timed-out native call.
    if (!release()) { normal = false; code = 'ENDPOINT_FAILED'; origin = 'OTHER' }
    const terminalOrigin = normal ? 'NORMAL' :
      ['IDLE', 'LIFETIME', 'OPERATION', 'SEND'].includes(origin) ? origin : 'OTHER'
    try { if (onStopOrigin) onStopOrigin(terminalOrigin) } catch (_) {}
    try { onStop(Object.freeze({ normal, code })) } catch (_) {}
  }

  function idle() {
    clear(idleTimer)
    if (!stopped) idleTimer = setTimer(() => stop(false, 'TIMEOUT', 'IDLE'), IDLE_TIMEOUT_MS)
  }

  function fail() { stop(false, 'ENDPOINT_FAILED') }

  async function call(operation) {
    endpointBusy = true
    try { return await operation() } finally {
      endpointBusy = false
      if (stopped) release()
    }
  }

  // Sender callback and return value must both succeed. A false return means
  // backpressure/uncertain delivery here, not permission to resend the message.
  function send(message, terminal = false) {
    if (stopped) return
    let wire
    try { wire = encodeResponse(message) } catch (_) { fail(); return }
    if (!channel.connected) { fail(); return }
    let returned = false
    let callbackSeen = false
    let callbackError = false
    let completed = false
    const finish = () => {
      if (completed || !returned || !callbackSeen || stopped) return
      completed = true
      clear(sendTimer)
      if (callbackError) { fail(); return }
      pending = false
      if (terminal) stop(message.ok === true, message.ok === true ? 'SHUTDOWN' : 'ENDPOINT_FAILED')
      else idle()
    }
    sendTimer = setTimer(() => stop(false, 'TIMEOUT', 'SEND'), SEND_TIMEOUT_MS)
    try {
      const accepted = channel.send(wire, error => {
        // A double callback is a failed channel contract; never admit more work.
        if (callbackSeen) { fail(); return }
        callbackSeen = true
        callbackError = Boolean(error)
        finish()
      })
      returned = true
      if (accepted !== true) { fail(); return }
      finish()
    } catch (_) { fail() }
  }

  function result(request, payload) {
    return { v: 1, run: request.run, endpoint: request.endpoint,
      seq: request.seq, op: request.op, ok: true, payload }
  }

  async function execute(request) {
    let payload
    try {
      if (request.op === 'open') {
        // Assignment happens within call() so a stopped asynchronous factory's
        // eventual endpoint is closed without creating another one.
        await call(async () => {
          endpoint = await createEndpoint({ endpoint: request.endpoint, run: request.run,
            address: `two-process-${request.run}-${request.endpoint}` })
        })
        if (stopped) return
        if (!endpoint || ['bindPeer', 'prepareText', 'readPrepared', 'receive', 'close']
          .some(method => typeof endpoint[method] !== 'function')) throw new Error('ENDPOINT_FAILED')
        payload = { bundle: publicBundleString(endpoint.publicBundle), pid }
        phase = 'unbound'
      } else if (request.op === 'pin') {
        const peer = request.payload
        await call(() => endpoint.bindPeer({
          address: `two-process-${request.run}-${peer.peer}`,
          bundle: parseBundle(peer.bundle),
          expectedIdentityKey: base64Bytes(peer.identityKey, 33, 33),
        }))
        if (stopped) return
        phase = 'ready'
        payload = {}
      } else if (request.op === 'prepare') {
        const record = await call(() => endpoint.prepareText(request.payload.text))
        if (stopped) return
        if (!record || typeof record !== 'object' || Array.isArray(record) ||
            Object.keys(record).sort().join(',') !== 'id,length,type' ||
            typeof record.id !== 'string' || !/^[0-9a-f]{64}$/.test(record.id) ||
            ![2, 3].includes(record.type) || !Number.isInteger(record.length) ||
            record.length < 1 || record.length > MAX_CIPHERTEXT_BYTES) throw new Error('ENDPOINT_FAILED')
        const packet = await call(() => endpoint.readPrepared(record.id))
        if (stopped) return
        if (!packet || typeof packet !== 'object' || Array.isArray(packet) ||
            Object.keys(packet).sort().join(',') !== 'bytes,type' || packet.type !== record.type ||
            !(packet.bytes instanceof Uint8Array) || packet.bytes.byteLength !== record.length ||
            (typeof SharedArrayBuffer !== 'undefined' && packet.bytes.buffer instanceof SharedArrayBuffer)) {
          throw new Error('ENDPOINT_FAILED')
        }
        // readPrepared only reads a committed preparation owned by this endpoint.
        // Re-encoding exactly these copied bytes neither re-encrypts nor maps types.
        payload = { id: record.id, type: record.type, length: record.length,
          ciphertext: Buffer.from(packet.bytes).toString('base64') }
      } else if (request.op === 'receive') {
        const text = await call(() => endpoint.receive({ type: request.payload.type,
          bytes: base64Bytes(request.payload.ciphertext) }))
        if (stopped) return
        payload = { text }
      } else {
        // A shutdown command is admitted only while idle, so close cannot race
        // the endpoint. Its acknowledgement is not evidence of OS termination.
        if (!release()) throw new Error('ENDPOINT_FAILED')
        phase = 'closing'
        payload = {}
      }
      if (stopped) return
      clear(operationTimer)
      send(result(request, payload), request.op === 'shutdown')
    } catch (_) {
      if (stopped) return
      clear(operationTimer)
      phase = 'closing'
      // The command has settled; stop accepting work before the bounded error
      // response. Native exceptions, private records and stack text never leave.
      release()
      send({ v: 1, run: request.run, endpoint: request.endpoint, seq: request.seq,
        op: request.op, ok: false, code: 'ENDPOINT_FAILED' }, true)
    }
  }

  function message(wire, handle) {
    if (stopped) return
    let request
    try {
      // This protocol never transfers sockets, servers, or other sendHandle values.
      if (handle !== undefined && handle !== null) throw new Error('ENDPOINT_FAILED')
      request = parseRequest(wire)
      if (pending || phase === 'closing' || request.seq !== nextSequence ||
          nextSequence > MAX_REQUESTS) throw new Error('ENDPOINT_FAILED')
      if (!identity) {
        if (phase !== 'new' || request.op !== 'open') throw new Error('ENDPOINT_FAILED')
        identity = { endpoint: request.endpoint, run: request.run }
      } else if (request.endpoint !== identity.endpoint || request.run !== identity.run) {
        throw new Error('ENDPOINT_FAILED')
      }
      if ((phase === 'new' && request.op !== 'open') ||
          (phase === 'unbound' && !['pin', 'shutdown'].includes(request.op)) ||
          (phase === 'ready' && !['prepare', 'receive', 'shutdown'].includes(request.op))) {
        throw new Error('ENDPOINT_FAILED')
      }
      if (['prepare', 'receive'].includes(request.op)) {
        if (operations >= MAX_EXCHANGES) throw new Error('ENDPOINT_FAILED')
        operations += 1
      }
    } catch (_) { fail(); return }
    nextSequence += 1
    pending = true
    clear(idleTimer)
    operationTimer = setTimer(() => stop(false, 'TIMEOUT', 'OPERATION'), OPERATION_TIMEOUT_MS)
    // execute contains every asynchronous rejection; there is no command queue.
    void execute(request)
  }

  channel.on('message', message)
  channel.on('disconnect', fail)
  channel.on('error', fail)
  lifetimeTimer = setTimer(() => stop(false, 'TIMEOUT', 'LIFETIME'), LIFETIME_MS)
  idle()
  if (!channel.connected) fail()
  return Object.freeze({ close() { stop(false, 'CLOSED') } })
}

module.exports = { createWorker }
