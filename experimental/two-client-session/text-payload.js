const { TextDecoder } = require('node:util')
const { Payload, PayloadEntry } = require('../../src/cashweb/relay/relay_pb')

const MAX_TEXT_UNITS = 1024
const MAX_TEXT_BYTES = 1024
const MAX_PAYLOAD_BYTES = 4096

function refuse(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function encodeTextPayload(text) {
  if (typeof text !== 'string' || !text.length || text.length > MAX_TEXT_UNITS ||
      !text.isWellFormed()) refuse('SESSION_INVALID_TEXT')
  const body = Buffer.from(text, 'utf8')
  if (body.length > MAX_TEXT_BYTES) refuse('SESSION_INVALID_TEXT')
  const entry = new PayloadEntry()
  entry.setKind('text-utf8')
  entry.setBody(body)
  const payload = new Payload()
  payload.setTimestamp(0)
  payload.setEntriesList([entry])
  return Buffer.from(payload.serializeBinary())
}

function decodeTextPayload(input) {
  try {
    if (!Buffer.isBuffer(input) || !input.length || input.length > MAX_PAYLOAD_BYTES ||
        input.buffer instanceof SharedArrayBuffer) refuse('SESSION_INVALID_PAYLOAD')
    const bytes = Buffer.from(input)
    const payload = Payload.deserializeBinary(bytes)
    const entries = payload.getEntriesList()
    if (payload.getTimestamp() !== 0 || entries.length !== 1 ||
        entries[0].getKind() !== 'text-utf8' || entries[0].getHeadersList().length !== 0) {
      refuse('SESSION_INVALID_PAYLOAD')
    }
    const body = entries[0].getBody_asU8()
    if (!body.length || body.length > MAX_TEXT_BYTES) refuse('SESSION_INVALID_PAYLOAD')
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
    // Reconstruction rejects unknown fields, duplicate fields and noncanonical encodings.
    if (!encodeTextPayload(text).equals(bytes)) refuse('SESSION_INVALID_PAYLOAD')
    return text
  } catch (_) {
    refuse('SESSION_INVALID_PAYLOAD')
  }
}

module.exports = { encodeTextPayload, decodeTextPayload, MAX_PAYLOAD_BYTES }
