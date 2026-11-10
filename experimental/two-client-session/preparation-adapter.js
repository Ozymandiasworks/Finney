const { Buffer } = require('node:buffer')

const MAX_ATTEMPTS = 20
const MAX_CIPHERTEXT_BYTES = 1024 * 1024
const ID = /^[0-9a-f]{64}$/

function refuse(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function validType(type) { return type === 3 || type === 2 }

function createPeerPreparationAdapter({ sender, recipient } = {}) {
  if ((typeof process.type !== 'undefined' && process.type !== 'browser') ||
      !sender || !recipient || sender === recipient ||
      typeof sender.prepareText !== 'function' || typeof sender.readPrepared !== 'function' ||
      typeof sender.close !== 'function' || typeof recipient.receive !== 'function' ||
      typeof recipient.close !== 'function') refuse('INVALID_REQUEST')

  let closed = false
  let pending = false
  let attempts = 0

  function releaseEndpoints() {
    const closingSender = sender
    const closingRecipient = recipient
    sender = null
    recipient = null
    try { if (closingSender) closingSender.close() } catch (_) {}
    try { if (closingRecipient) closingRecipient.close() } catch (_) {}
  }

  function active() { if (closed) refuse('CLOSED') }

  function close() {
    closed = true
    if (!pending) releaseEndpoints()
  }

  async function prepare(text) {
    if (closed) return { ok: false, code: 'CLOSED' }
    if (attempts >= MAX_ATTEMPTS) return { ok: false, code: 'LIMIT' }
    attempts += 1
    if (pending) return { ok: false, code: 'BUSY' }
    if (typeof text !== 'string' || !text.length || text.length > 1024 ||
        !text.isWellFormed() || Buffer.byteLength(text, 'utf8') > 1024) {
      return { ok: false, code: 'INVALID_REQUEST' }
    }
    pending = true
    try {
      const record = await sender.prepareText(text)
      active()
      if (!record || typeof record !== 'object' || Array.isArray(record)) refuse('CLOSED')
      const { id, type, length } = record
      if (typeof id !== 'string' || id.length !== 64 || !ID.test(id) || !validType(type) ||
          !Number.isInteger(length) || length <= 0 || length > MAX_CIPHERTEXT_BYTES) {
        refuse('CLOSED')
      }

      const packet = await sender.readPrepared(id)
      active()
      if (!packet || typeof packet !== 'object' || Array.isArray(packet)) refuse('CLOSED')
      const { type: packetType, bytes } = packet
      if (packetType !== type || !(bytes instanceof Uint8Array) ||
          !bytes.byteLength || bytes.byteLength > MAX_CIPHERTEXT_BYTES ||
          bytes.byteLength !== length ||
          (typeof SharedArrayBuffer !== 'undefined' && bytes.buffer instanceof SharedArrayBuffer)) {
        refuse('CLOSED')
      }

      const received = await recipient.receive({ type, bytes: new Uint8Array(bytes) })
      active()
      if (received !== text) refuse('CLOSED')
      return { ok: true, artifactId: id, ciphertextBytes: length, verified: true }
    } catch (_) {
      closed = true
      return { ok: false, code: 'CLOSED' }
    } finally {
      pending = false
      if (closed) releaseEndpoints()
    }
  }

  return Object.freeze({ prepare, close })
}

module.exports = { createPeerPreparationAdapter }
