function refuse(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function copy(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))) return value
  if (Buffer.isBuffer(value)) {
    if (value.buffer instanceof SharedArrayBuffer) refuse('MEMORY_INVALID_VALUE')
    return Buffer.from(value)
  }
  if (Array.isArray(value)) return value.map(copy)
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copy(item)]))
  }
  refuse('MEMORY_INVALID_VALUE')
}

function createMemoryState() {
  let records = new Map()

  function active() {
    if (!records) refuse('MEMORY_CLOSED')
  }

  function validKey(key) {
    if (typeof key !== 'string' || !key.length || key.length > 1024) {
      refuse('MEMORY_INVALID_KEY')
    }
  }

  async function batch(operations) {
    active()
    if (!Array.isArray(operations)) refuse('MEMORY_INVALID_BATCH')
    const next = new Map([...records].map(([key, value]) => [key, copy(value)]))
    for (const operation of operations) {
      if (!operation || !['put', 'del'].includes(operation.type)) {
        refuse('MEMORY_INVALID_BATCH')
      }
      validKey(operation.key)
      if (operation.type === 'del') next.delete(operation.key)
      else next.set(operation.key, copy(operation.value))
    }
    // State replacement occurs synchronously after all operations are copied/validated.
    records = next
  }

  return Object.freeze({
    async get(key) {
      active()
      validKey(key)
      return records.has(key) ? copy(records.get(key)) : undefined
    },
    put(key, value) { return batch([{ type: 'put', key, value }]) },
    batch,
    close() {
      if (records) records.clear()
      records = null
    },
  })
}

module.exports = { createMemoryState }
