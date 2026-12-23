'use strict'

const { LIFETIME_MS } = require('../../two-process-session/protocol')

function unavailable() {
  const error = new Error('PEER_PREPARATION_UNAVAILABLE')
  error.code = 'PEER_PREPARATION_UNAVAILABLE'
  throw error
}

// Trusted-main bridge only. The supplied Task1 coordinator owns the two direct
// child handles and its unchanged exchange/lifecycle protocol. No endpoint or
// private session state is constructed in Electron.
function createPeerBootstrap({ createCoordinator, spawnChild, runId, onUnavailable = () => {} }) {
  if ((typeof process.type !== 'undefined' && process.type !== 'browser') ||
      typeof createCoordinator !== 'function' || typeof spawnChild !== 'function' ||
      typeof onUnavailable !== 'function' || typeof runId !== 'string' ||
      !/^[0-9a-f]{32}$/.test(runId)) unavailable()

  let started = false
  let closed = false
  let notified = false
  let closePromise
  let coordinator

  function close() {
    closed = true // Admission closes before the asynchronous lifecycle begins.
    if (!closePromise) {
      try { closePromise = Promise.resolve(coordinator.close()) }
      catch (error) { closePromise = Promise.reject(error) }
      // Internal fault paths initiate closure too; trusted main still receives
      // the original result/rejection when it awaits this same promise.
      closePromise.catch(() => {})
    }
    return closePromise
  }

  function fault() {
    close()
    if (notified) return
    notified = true
    queueMicrotask(() => { try { onUnavailable() } catch (_) {} })
  }

  coordinator = createCoordinator({ run: runId,
    setTimer(callback, milliseconds) {
      return setTimeout(callback, milliseconds === LIFETIME_MS ? 600000 : milliseconds)
    },
    spawnChild(endpoint) {
      if (closed) unavailable()
      const child = spawnChild(endpoint)
      // These listeners only seal the GUI bridge. Task1 alone owns response
      // validation, deadlines, shutdown requests, termination and exit evidence.
      if (child && typeof child.on === 'function') {
        for (const event of ['error', 'disconnect', 'exit']) {
          child.on(event, () => { if (!closed) fault() })
        }
      }
      return child
    },
  })
  if (!coordinator || ['start', 'exchange', 'close']
    .some(name => typeof coordinator[name] !== 'function')) unavailable()

  const adapter = Object.freeze({
    close,
    async prepare(text) {
      if (closed || !started) return { ok: false, code: 'CLOSED' }
      try {
        // The renderer cannot select an endpoint, peer, path or launcher.
        const result = await coordinator.exchange('client-a', text)
        if (closed) return { ok: false, code: 'CLOSED' }
        if (result?.ok === false && ['BUSY', 'LIMIT', 'INVALID_REQUEST'].includes(result.code)) {
          return { ok: false, code: result.code }
        }
        if (result?.ok !== true || result.verified !== true ||
            result.from !== 'client-a' || result.to !== 'client-b' ||
            ![2, 3].includes(result.nativeType) ||
            typeof result.artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(result.artifactId) ||
            !Number.isInteger(result.ciphertextBytes) || result.ciphertextBytes < 1 ||
            result.ciphertextBytes > 1048576) {
          fault()
          return { ok: false, code: 'CLOSED' }
        }
        // Task1 checks exact recipient text before returning verified success.
        return { ok: true, artifactId: result.artifactId,
          ciphertextBytes: result.ciphertextBytes, verified: true }
      } catch (_) {
        fault()
        return { ok: false, code: 'CLOSED' }
      }
    },
  })

  async function start() {
    if (closed || started) unavailable()
    started = true
    try {
      const result = await coordinator.start()
      if (closed || result?.ok !== true) unavailable()
      return adapter
    } catch (_) {
      fault()
      unavailable()
    }
  }

  return Object.freeze({ start, close })
}

module.exports = { createPeerBootstrap }
