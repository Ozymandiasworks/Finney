'use strict'

// This is an internal inherited-IPC format, not a relay encryption envelope.
const {
  parsePublicBundle, serializePublicBundle,
} = require('../../src-electron/signal-profile-bundle')

const MAX_EXCHANGES = 20
const MAX_REQUESTS = 23 // open, pin, at most 20 operations, shutdown
const MAX_CIPHERTEXT_BYTES = 1024 * 1024
const MAX_BUNDLE_BYTES = 4096
const MAX_WIRE_BYTES = 1414488 // maximum base64 ciphertext plus 16 KiB overhead
const OPERATION_TIMEOUT_MS = 10000
const SEND_TIMEOUT_MS = 10000
const IDLE_TIMEOUT_MS = 30000
const LIFETIME_MS = 120000
const ENDPOINTS = Object.freeze(['client-a', 'client-b'])
const OPERATIONS = Object.freeze(['open', 'pin', 'prepare', 'receive', 'shutdown'])

function invalid() {
  const error = new Error('INVALID_MESSAGE')
  error.code = 'INVALID_MESSAGE'
  throw error
}

function exactKeys(value, expected) {
  if (!value || typeof value !== 'object' ||
      Object.getPrototypeOf(value) !== Object.prototype) invalid()
  const keys = Reflect.ownKeys(value)
  if (keys.length !== expected.length || keys.some(key => !expected.includes(key))) invalid()
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(Object.getOwnPropertyDescriptor(value, key), 'value')) {
      invalid()
    }
  }
}

function integer(value, maximum) {
  if (!Number.isSafeInteger(value) || value < 1 || value > maximum) invalid()
}

function validateText(text) {
  if (typeof text !== 'string' || !text.length || text.length > 1024 ||
      !text.isWellFormed() || Buffer.byteLength(text, 'utf8') > 1024) invalid()
  return true
}

function base64Bytes(value, maximum = MAX_CIPHERTEXT_BYTES, exactLength) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > MAX_CIPHERTEXT_BYTES ||
      typeof value !== 'string' || !value.length ||
      value.length > Math.ceil(maximum / 3) * 4) invalid()
  const bytes = Buffer.from(value, 'base64')
  if (!bytes.length || bytes.length > maximum || bytes.toString('base64') !== value ||
      (exactLength !== undefined && bytes.length !== exactLength)) invalid()
  return bytes
}

function parseBundle(value) {
  try {
    if (typeof value !== 'string' || !value.length || value.length > MAX_BUNDLE_BYTES ||
        Buffer.byteLength(value, 'utf8') > MAX_BUNDLE_BYTES) invalid()
    const bundle = parsePublicBundle(Buffer.from(value, 'utf8'))
    // Existing parsing deliberately selects public fields. This roundtrip also
    // refuses any extra field, duplicate key, whitespace or alternate encoding.
    if (serializePublicBundle(bundle).toString('utf8') !== value) invalid()
    return bundle
  } catch (_) { invalid() }
}

function publicBundleString(bundle) {
  try {
    const value = serializePublicBundle(bundle).toString('utf8')
    parseBundle(value)
    return value
  } catch (_) { invalid() }
}

function validType(type) {
  if (type !== 2 && type !== 3) invalid()
}

function common(message) {
  if (message.v !== 1 || typeof message.run !== 'string' ||
      !/^[0-9a-f]{32}$/.test(message.run) || !ENDPOINTS.includes(message.endpoint) ||
      !OPERATIONS.includes(message.op)) invalid()
  integer(message.seq, MAX_REQUESTS)
}

function request(message) {
  exactKeys(message, ['v', 'run', 'endpoint', 'seq', 'op', 'payload'])
  common(message)
  const payload = message.payload
  if (message.op === 'open' || message.op === 'shutdown') exactKeys(payload, [])
  if (message.op === 'pin') {
    exactKeys(payload, ['peer', 'bundle', 'identityKey'])
    if (!ENDPOINTS.includes(payload.peer) || payload.peer === message.endpoint) invalid()
    const bundle = parseBundle(payload.bundle)
    if (!bundle.identityKey.equals(base64Bytes(payload.identityKey, 33, 33))) invalid()
  }
  if (message.op === 'prepare') {
    exactKeys(payload, ['text'])
    validateText(payload.text)
  }
  if (message.op === 'receive') {
    exactKeys(payload, ['type', 'ciphertext'])
    validType(payload.type)
    base64Bytes(payload.ciphertext)
  }
  return message
}

function response(message) {
  if (message && message.ok === false) {
    exactKeys(message, ['v', 'run', 'endpoint', 'seq', 'op', 'ok', 'code'])
    common(message)
    if (message.code !== 'ENDPOINT_FAILED') invalid()
    return message
  }
  exactKeys(message, ['v', 'run', 'endpoint', 'seq', 'op', 'ok', 'payload'])
  common(message)
  if (message.ok !== true) invalid()
  const payload = message.payload
  if (message.op === 'open') {
    exactKeys(payload, ['bundle', 'pid'])
    parseBundle(payload.bundle)
    integer(payload.pid, 0xffffffff)
  }
  if (message.op === 'pin' || message.op === 'shutdown') exactKeys(payload, [])
  if (message.op === 'prepare') {
    exactKeys(payload, ['id', 'type', 'length', 'ciphertext'])
    if (typeof payload.id !== 'string' || !/^[0-9a-f]{64}$/.test(payload.id)) invalid()
    validType(payload.type)
    integer(payload.length, MAX_CIPHERTEXT_BYTES)
    base64Bytes(payload.ciphertext, MAX_CIPHERTEXT_BYTES, payload.length)
  }
  if (message.op === 'receive') {
    exactKeys(payload, ['text'])
    validateText(payload.text)
  }
  return message
}

function parse(wire, validate) {
  try {
    if (typeof wire !== 'string' || !wire.length || wire.length > MAX_WIRE_BYTES ||
        Buffer.byteLength(wire, 'utf8') > MAX_WIRE_BYTES) invalid()
    const message = JSON.parse(wire)
    // JSON.parse alone accepts duplicate keys. Only our exact JSON serialization
    // is admitted; this check rejects duplicates rather than silently selecting one.
    if (JSON.stringify(message) !== wire) invalid()
    return validate(message)
  } catch (_) { invalid() }
}

function encode(message, validate) {
  try {
    validate(message)
    const wire = JSON.stringify(message)
    // Same bounds and representation checks in both directions.
    parse(wire, validate)
    return wire
  } catch (_) { invalid() }
}

module.exports = {
  MAX_EXCHANGES, MAX_REQUESTS, MAX_CIPHERTEXT_BYTES, MAX_BUNDLE_BYTES, MAX_WIRE_BYTES,
  OPERATION_TIMEOUT_MS, SEND_TIMEOUT_MS, IDLE_TIMEOUT_MS, LIFETIME_MS, ENDPOINTS,
  validateText, base64Bytes, parseBundle, publicBundleString,
  encodeRequest: message => encode(message, request),
  parseRequest: wire => parse(wire, request),
  encodeResponse: message => encode(message, response),
  parseResponse: wire => parse(wire, response),
}
