'use strict'

const { randomBytes } = require('node:crypto')
const {
  ENDPOINTS, MAX_EXCHANGES, MAX_REQUESTS, OPERATION_TIMEOUT_MS, LIFETIME_MS,
  validateText, parseBundle, encodeRequest, parseResponse,
} = require('./protocol')

const EXIT_TIMEOUT_MS = 3000
const TERMINATE_TIMEOUT_MS = 3000

function closed() {
  const error = new Error('CLOSED')
  error.code = 'CLOSED'
  return error
}

// A trusted launcher supplies *only directly created* ChildProcess handles.
// Tests supply process doubles. This module never imports native crypto or owns
// an endpoint, private store, filesystem artifact store, or persistent identity.
function createCoordinator({ spawnChild, run = randomBytes(16).toString('hex'),
  setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  if ((typeof process.type !== 'undefined' && process.type !== 'browser') ||
      typeof spawnChild !== 'function' || typeof run !== 'string' ||
      !/^[0-9a-f]{32}$/.test(run)) throw new Error('INVALID_COORDINATOR')

  let phase = 'new'
  let attempts = 0
  let exchangePending = false
  let activeTask = null
  let cleanupPromise = null
  let cleanupFinished = false
  let lifetimeTimer
  let failure = null
  const owned = []

  function rejectPending(peer) {
    const pending = peer.pending
    if (!pending) return
    peer.pending = null
    clearTimer(pending.timer)
    pending.response = null
    pending.reject(closed())
  }

  function fail(code) {
    if (cleanupFinished) return
    if (!failure) failure = code
    phase = 'closing'
    for (const peer of owned) rejectPending(peer)
    // Defer cleanup creation so a synchronous launcher/send double cannot make
    // cleanup miss the active task or another just-returned owned child handle.
    queueMicrotask(() => { void ensureCleanup() })
  }

  function active(expected) {
    if (phase !== expected || failure) throw closed()
  }

  function receive(peer, wire, handle) {
    if (cleanupFinished) return
    try {
      if (handle !== undefined && handle !== null) throw closed()
      const message = parseResponse(wire)
      const pending = peer.pending
      if (!pending || pending.response || message.run !== run ||
          message.endpoint !== peer.endpoint || message.seq !== pending.seq ||
          message.op !== pending.op || message.ok !== true) throw closed()
      if (message.op === 'open' && message.payload.pid !== peer.pid) throw closed()
      // Receipt of an ack proves only that this application response arrived.
      if (message.op === 'shutdown') peer.shutdownAcknowledged = true
      pending.response = message.payload
      settle(peer, pending)
    } catch (_) { fail('INVALID_RESPONSE') }
  }

  function settle(peer, pending) {
    if (peer.pending !== pending || !pending.sendReturned ||
        !pending.sendSucceeded || !pending.response) return
    peer.pending = null
    clearTimer(pending.timer)
    const response = pending.response
    pending.response = null
    pending.resolve(response)
  }

  function acquire(endpoint) {
    const child = spawnChild(endpoint)
    if (!child || owned.some(peer => peer.child === child)) throw closed()
    const peer = { endpoint, child, pid: Number.isSafeInteger(child.pid) ? child.pid : null,
      sequence: 0, pending: null, exit: null, exitWaiters: new Set(),
      shutdownSent: false, shutdownAcknowledged: false,
      terminationRequested: false, terminationAccepted: null }
    // Ownership begins as soon as a handle is returned, including partial startup.
    owned.push(peer)
    if (typeof child.on !== 'function' || typeof child.send !== 'function' ||
        typeof child.kill !== 'function' || typeof child.disconnect !== 'function') throw closed()
    child.on('message', (wire, handle) => receive(peer, wire, handle))
    child.on('error', () => fail('IPC_FAILED'))
    child.on('disconnect', () => {
      if (!peer.shutdownAcknowledged && !peer.terminationRequested) fail('IPC_FAILED')
    })
    child.on('exit', (code, signal) => {
      if (peer.exit) { fail('CHILD_EXIT'); return }
      peer.exit = {
        code: Number.isInteger(code) ? code : null,
        signal: typeof signal === 'string' && signal.length <= 32 ? signal : null,
      }
      for (const done of [...peer.exitWaiters]) done()
      if (!peer.shutdownAcknowledged || code !== 0 || signal !== null) fail('CHILD_EXIT')
    })
    if (peer.pid === null || peer.pid <= 0 || peer.pid > 0xffffffff ||
        peer.pid === process.pid || owned.some(other => other !== peer && other.pid === peer.pid) ||
        child.connected !== true) throw closed()
    return peer
  }

  function request(peer, op, payload) {
    if (failure || peer.exit || peer.pending || peer.child.connected !== true ||
        peer.sequence >= MAX_REQUESTS ||
        (op === 'shutdown' ? phase !== 'closing' : !['starting', 'ready'].includes(phase))) {
      fail('IPC_FAILED')
      return Promise.reject(closed())
    }
    let wire
    const seq = ++peer.sequence
    try { wire = encodeRequest({ v: 1, run, endpoint: peer.endpoint, seq, op, payload }) }
    catch (_) { fail('INVALID_REQUEST'); return Promise.reject(closed()) }
    if (op === 'shutdown') peer.shutdownSent = true
    return new Promise((resolve, reject) => {
      const pending = { seq, op, resolve, reject, response: null,
        sendReturned: false, sendSucceeded: false, callbackSeen: false, timer: null }
      peer.pending = pending
      pending.timer = setTimer(() => fail('REQUEST_TIMEOUT'), OPERATION_TIMEOUT_MS)
      try {
        const accepted = peer.child.send(wire, error => {
          if (pending.callbackSeen) { fail('IPC_FAILED'); return }
          pending.callbackSeen = true
          if (error) { fail('IPC_FAILED'); return }
          pending.sendSucceeded = true
          settle(peer, pending)
        })
        pending.sendReturned = true
        // false can mean backpressure, not definite non-delivery. Never resend.
        if (accepted !== true) { fail('IPC_FAILED'); return }
        settle(peer, pending)
      } catch (_) { fail('IPC_FAILED') }
    })
  }

  function start() {
    if (phase !== 'new') return Promise.resolve({ ok: false, code: 'CLOSED' })
    phase = 'starting'
    lifetimeTimer = setTimer(() => fail('LIFETIME_TIMEOUT'), LIFETIME_MS)
    activeTask = (async () => {
      try {
        const a = acquire('client-a')
        active('starting')
        const b = acquire('client-b')
        active('starting')
        const publicA = await request(a, 'open', {})
        active('starting')
        const publicB = await request(b, 'open', {})
        active('starting')
        // Capture fixture pins on each owned channel before transferring bundles.
        // This trust comes from the trusted local bootstrap, not a person's identity.
        const pinA = parseBundle(publicA.bundle).identityKey.toString('base64')
        const pinB = parseBundle(publicB.bundle).identityKey.toString('base64')
        if (pinA === pinB) throw closed()
        await request(a, 'pin', { peer: b.endpoint, bundle: publicB.bundle, identityKey: pinB })
        active('starting')
        await request(b, 'pin', { peer: a.endpoint, bundle: publicA.bundle, identityKey: pinA })
        active('starting')
        phase = 'ready'
        return { ok: true }
      } catch (_) {
        if (phase !== 'closing') fail('START_FAILED')
        return { ok: false, code: 'CLOSED' }
      }
    })()
    return activeTask
  }

  function exchange(from, text) {
    if (phase !== 'ready') return Promise.resolve({ ok: false, code: 'CLOSED' })
    if (attempts >= MAX_EXCHANGES) return Promise.resolve({ ok: false, code: 'LIMIT' })
    attempts += 1 // Preserve the adapter budget: invalid and busy calls also count.
    if (exchangePending) return Promise.resolve({ ok: false, code: 'BUSY' })
    try {
      if (!ENDPOINTS.includes(from)) throw closed()
      validateText(text)
    } catch (_) { return Promise.resolve({ ok: false, code: 'INVALID_REQUEST' }) }
    exchangePending = true
    activeTask = (async () => {
      try {
        const sender = owned.find(peer => peer.endpoint === from)
        const recipient = owned.find(peer => peer.endpoint !== from)
        const prepared = await request(sender, 'prepare', { text })
        active('ready')
        // Forward the exact canonical base64 returned after prepare+readPrepared.
        // Do not regenerate, transform, map legacy enum values, or retry ciphertext.
        const received = await request(recipient, 'receive', {
          type: prepared.type, ciphertext: prepared.ciphertext,
        })
        active('ready')
        if (received.text !== text) { fail('TEXT_MISMATCH'); throw closed() }
        return { ok: true, from, to: recipient.endpoint, artifactId: prepared.id,
          nativeType: prepared.type, ciphertextBytes: prepared.length, verified: true }
      } catch (_) {
        if (phase !== 'closing') fail('EXCHANGE_FAILED')
        return { ok: false, code: 'CLOSED' }
      } finally { exchangePending = false }
    })()
    return activeTask
  }

  function waitForExit(peer, milliseconds) {
    if (peer.exit) return Promise.resolve(true)
    return new Promise(resolve => {
      let timer
      const done = () => {
        clearTimer(timer)
        peer.exitWaiters.delete(done)
        resolve(Boolean(peer.exit))
      }
      peer.exitWaiters.add(done)
      timer = setTimer(done, milliseconds)
    })
  }

  function terminate(peer) {
    if (peer.exit || peer.terminationRequested) return
    peer.terminationRequested = true
    // Only the direct ChildProcess handle; no PID lookup, process group or tree.
    try { peer.terminationAccepted = peer.child.kill('SIGTERM') === true }
    catch (_) { peer.terminationAccepted = false }
    try { if (peer.child.connected) peer.child.disconnect() } catch (_) {}
  }

  function ensureCleanup() {
    if (cleanupPromise) return cleanupPromise
    phase = 'closing'
    clearTimer(lifetimeTimer)
    const drain = activeTask
    // Assign the promise before running cleanup, including synchronous doubles.
    cleanupPromise = Promise.resolve().then(async () => {
      if (!failure && drain) await drain
      if (!failure && owned.length) {
        // Each child has no pending command now. Two shutdown requests are safe;
        // this never creates a second pending exchange or an endpoint operation.
        await Promise.all(owned.map(peer => request(peer, 'shutdown', {})))
          .catch(() => { if (!failure) fail('SHUTDOWN_FAILED') })
        if (!failure) {
          const exits = await Promise.all(owned.map(peer => waitForExit(peer, EXIT_TIMEOUT_MS)))
          if (exits.some(observed => !observed)) fail('EXIT_TIMEOUT')
        }
      }
      if (failure) {
        for (const peer of owned) terminate(peer)
        await Promise.all(owned.map(peer => waitForExit(peer, TERMINATE_TIMEOUT_MS)))
      }
      cleanupFinished = true
      phase = 'closed'
      // Listeners and direct handles are retained. An unobserved child is not
      // detached/unref'ed or declared dead just because the observation timed out.
      const children = owned.map(peer => Object.freeze({
        endpoint: peer.endpoint, pid: peer.pid,
        shutdownAcknowledged: peer.shutdownAcknowledged,
        exitObserved: Boolean(peer.exit), exitCode: peer.exit?.code ?? null,
        signal: peer.exit?.signal ?? null, terminationRequested: peer.terminationRequested,
        terminationAccepted: peer.terminationAccepted,
      }))
      return Object.freeze({ ok: !failure, failure,
        children: Object.freeze(children),
        unobservedDirectChildren: children.filter(child => !child.exitObserved).length,
        descendantControl: 'not-established' })
    })
    return cleanupPromise
  }

  function close() {
    // Closing admission is synchronous even when an in-flight operation drains.
    // Before both endpoint assignments/pins complete, a child may still be new
    // and cannot accept shutdown. Cancel startup through the bounded fault path;
    // do not provision another endpoint merely so that it can be closed.
    if (phase === 'starting') fail('START_CANCELLED')
    if (phase !== 'closed') phase = 'closing'
    return ensureCleanup()
  }

  return Object.freeze({ start, exchange, close })
}

module.exports = { createCoordinator, EXIT_TIMEOUT_MS, TERMINATE_TIMEOUT_MS }
