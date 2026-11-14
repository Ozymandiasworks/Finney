const { isProxy } = require('node:util').types

const MAX_IDS = 20
const MAX_REQUESTS = 20
const MAX_REQUEST_BYTES = 2048
const MAX_RESPONSE_BYTES = 4096
const MAX_CIPHERTEXT_BYTES = 1024 * 1024
const ID = /^[0-9a-f]{64}$/
const REQUEST_ID = /^[0-9a-f]{32}$/

function invalid() { throw new Error('INVALID_BOUNDARY_DATA') }

function arrayValues(value) {
  if (isProxy(value) || !Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Array.prototype || value.length > MAX_IDS) invalid()
  const descriptors = Object.getOwnPropertyDescriptors(value)
  const length = descriptors.length.value
  if (Reflect.ownKeys(descriptors).length !== length + 1) invalid()
  const result = []
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(descriptors, index) ||
        !Object.hasOwn(descriptors[index], 'value')) invalid()
    result.push(descriptors[index].value)
  }
  return result
}

function validIds(ids) {
  const seen = new Set()
  for (const id of ids) {
    if (typeof id !== 'string' || id.length !== 64 || !ID.test(id) || seen.has(id)) invalid()
    seen.add(id)
  }
  return seen
}

function copyMetadata(output, ids) {
  const rows = arrayValues(output)
  if (rows.length !== ids.length) invalid()
  return rows.map((row, index) => {
    if (!row || typeof row !== 'object' || isProxy(row) ||
        Object.getPrototypeOf(row) !== Object.prototype) invalid()
    const fields = Object.getOwnPropertyDescriptors(row)
    const keys = ['id', 'ciphertextBytes', 'state']
    if (Reflect.ownKeys(fields).length !== keys.length ||
        keys.some(key => !Object.hasOwn(fields, key) || !Object.hasOwn(fields[key], 'value'))) invalid()
    const id = fields.id.value, ciphertextBytes = fields.ciphertextBytes.value
    if (id !== ids[index] || fields.state.value !== 'COMMITTED_CIPHERTEXT' ||
        !Number.isSafeInteger(ciphertextBytes) || ciphertextBytes < 1 ||
        ciphertextBytes > MAX_CIPHERTEXT_BYTES) invalid()
    return { id, ciphertextBytes, state: 'COMMITTED_CIPHERTEXT' }
  })
}

function failure(code, requestId = null) {
  return JSON.stringify({ version: 1, requestId, ok: false, code })
}

function createCommittedMetadataBoundary(inspectCommitted, knownIds) {
  let known
  try {
    if (typeof inspectCommitted !== 'function' || isProxy(inspectCommitted)) invalid()
    known = validIds(arrayValues(knownIds))
  } catch {
    throw new Error('METADATA_INVALID_CAPABILITY')
  }
  let state = 'OPEN', remaining = MAX_REQUESTS

  function parseRequest(text) {
    if (typeof text !== 'string' || text.length > MAX_REQUEST_BYTES ||
        Buffer.byteLength(text, 'utf8') > MAX_REQUEST_BYTES) invalid()
    const value = JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value) ||
        Object.keys(value).length !== 3 || value.version !== 1 ||
        typeof value.requestId !== 'string' || value.requestId.length !== 32 ||
        !REQUEST_ID.test(value.requestId)) invalid()
    const ids = arrayValues(value.ids)
    validIds(ids)
    if (ids.some(id => !known.has(id))) invalid()
    const request = { version: 1, requestId: value.requestId, ids }
    if (JSON.stringify(request) !== text) invalid()
    return request
  }

  return Object.freeze({
    request(text) {
      if (state === 'CLOSED') return failure('CLOSED')
      if (state === 'FAULTED') return failure('UNAVAILABLE')
      if (state === 'BUSY') {
        if (remaining > 0) remaining -= 1
        state = 'FAULTED'
        return failure('UNAVAILABLE')
      }
      if (remaining === 0) return failure('LIMIT')
      remaining -= 1
      let request
      try { request = parseRequest(text) } catch { return failure('INVALID_REQUEST') }
      state = 'BUSY'
      try {
        const ids = Object.freeze(request.ids)
        const artifacts = copyMetadata(inspectCommitted(ids), ids)
        if (state !== 'BUSY') return failure(state === 'CLOSED' ? 'CLOSED' : 'UNAVAILABLE', request.requestId)
        const response = JSON.stringify({ version: 1, requestId: request.requestId, ok: true, artifacts })
        if (response.length > MAX_RESPONSE_BYTES) invalid()
        state = 'OPEN'
        return response
      } catch {
        if (state !== 'CLOSED') state = 'FAULTED'
        return failure(state === 'CLOSED' ? 'CLOSED' : 'UNAVAILABLE', request.requestId)
      }
    },
    close() { state = 'CLOSED' },
  })
}

module.exports = { createCommittedMetadataBoundary, MAX_IDS, MAX_REQUESTS, MAX_REQUEST_BYTES,
  MAX_RESPONSE_BYTES }
