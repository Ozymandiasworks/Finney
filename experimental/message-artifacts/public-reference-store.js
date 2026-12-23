const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { isProxy } = require('node:util').types

const MAX_IDS = 20
const MAX_SNAPSHOT_BYTES = 2048
const ID = /^[0-9a-f]{64}$/
const failures = new WeakSet()

function refuse(code) {
  const error = new Error(code)
  error.code = code
  failures.add(error)
  throw error
}

function guarded(operation) {
  try { return operation() } catch (error) {
    if (failures.has(error)) throw error
    refuse('REFERENCE_IO_FAILED')
  }
}

function copyIds(input) {
  if (isProxy(input) || !Array.isArray(input) ||
      Object.getPrototypeOf(input) !== Array.prototype || input.length > MAX_IDS) {
    refuse('REFERENCE_INVALID_IDS')
  }
  const fields = Object.getOwnPropertyDescriptors(input)
  const length = fields.length.value
  if (Reflect.ownKeys(fields).length !== length + 1) refuse('REFERENCE_INVALID_IDS')
  const ids = [], seen = new Set()
  for (let index = 0; index < length; index += 1) {
    if (!Object.hasOwn(fields, index) || !Object.hasOwn(fields[index], 'value')) {
      refuse('REFERENCE_INVALID_IDS')
    }
    const id = fields[index].value
    if (typeof id !== 'string' || id.length !== 64 || !ID.test(id) || seen.has(id)) {
      refuse('REFERENCE_INVALID_IDS')
    }
    seen.add(id)
    ids.push(id)
  }
  return ids
}

function createPublicReferenceStore(options, io = fs) {
  return guarded(() => {
    if (process.type && process.type !== 'browser') refuse('REFERENCE_MAIN_REQUIRED')
    if (!options || typeof options !== 'object' || isProxy(options) ||
        Object.getPrototypeOf(options) !== Object.prototype) refuse('REFERENCE_INVALID_CONTEXT')
    const fields = Object.getOwnPropertyDescriptors(options)
    const keys = ['root', 'network', 'profile']
    if (Reflect.ownKeys(fields).length !== 3 || keys.some(key =>
      !Object.hasOwn(fields, key) || !Object.hasOwn(fields[key], 'value'))) {
      refuse('REFERENCE_INVALID_CONTEXT')
    }
    const suppliedRoot = fields.root.value, network = fields.network.value, profile = fields.profile.value
    if (typeof suppliedRoot !== 'string' || !path.isAbsolute(suppliedRoot) ||
        !['xec-testnet', 'xec-regtest'].includes(network) ||
        !['client-a', 'client-b'].includes(profile)) refuse('REFERENCE_INVALID_CONTEXT')
    const root = path.resolve(suppliedRoot)
    const prefix = Buffer.from(`finney-public-artifact-reference-snapshot-v1\0${network}\0${profile}\0`)
    const samePath = (a, b) => process.platform === 'win32'
      ? a.toLowerCase() === b.toLowerCase() : a === b
    const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
    const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
    const snapshotId = bytes => crypto.createHash('sha256').update(prefix).update(bytes).digest('hex')
    const encode = ids => Buffer.from(JSON.stringify({ version: 1,
      purpose: 'public-artifact-reference-snapshot', network, profile, ids }))
    const receipt = (id, bytes) => Buffer.from(JSON.stringify({ version: 1,
      purpose: 'public-artifact-reference-commit', network, profile, id,
      length: bytes.length, sha256: digest(bytes) }))

    function inspect(target, directory) {
      const info = io.lstatSync(target, { bigint: true })
      if (info.isSymbolicLink() || (directory ? !info.isDirectory() :
        (!info.isFile() || info.nlink !== 1n)) || info.ino === 0n ||
          !samePath(io.realpathSync.native(target), path.resolve(target))) {
        refuse('REFERENCE_UNSAFE_PATH')
      }
      return info
    }

    const rootIdentity = (() => {
      let current = root
      while (true) {
        inspect(current, true)
        const parent = path.dirname(current)
        if (parent === current) break
        current = parent
      }
      return inspect(root, true)
    })()

    function checkRoot() {
      if (!sameFile(rootIdentity, inspect(root, true))) refuse('REFERENCE_ROOT_CHANGED')
    }

    function checkDirectory(directory, identity) {
      checkRoot()
      const current = inspect(directory, true)
      if (identity && !sameFile(identity, current)) refuse('REFERENCE_DIRECTORY_CHANGED')
      return current
    }

    function readFile(target, maximum) {
      const before = inspect(target, false)
      if (before.size < 1n || before.size > BigInt(maximum)) refuse('REFERENCE_INVALID_LENGTH')
      const fd = io.openSync(target, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW || 0))
      try {
        const opened = io.fstatSync(fd, { bigint: true })
        if (!sameFile(before, opened) || !opened.isFile() || opened.nlink !== 1n ||
            opened.size !== before.size) refuse('REFERENCE_FILE_CHANGED')
        const bytes = Buffer.alloc(Number(before.size))
        let offset = 0
        while (offset < bytes.length) {
          const count = io.readSync(fd, bytes, offset, bytes.length - offset, offset)
          if (!Number.isSafeInteger(count) || count <= 0 || count > bytes.length - offset) {
            refuse('REFERENCE_INCOMPLETE')
          }
          offset += count
        }
        const after = io.fstatSync(fd, { bigint: true }), final = inspect(target, false)
        if (!sameFile(before, after) || !after.isFile() || after.nlink !== 1n ||
            after.size !== before.size || !sameFile(before, final) || final.size !== before.size) {
          refuse('REFERENCE_FILE_CHANGED')
        }
        return bytes
      } finally { io.closeSync(fd) }
    }

    function writeFile(target, bytes) {
      const fd = io.openSync(target, 'wx', 0o600)
      let failure
      try {
        const created = io.fstatSync(fd, { bigint: true })
        if (!created.isFile() || created.nlink !== 1n || created.ino === 0n || created.size !== 0n) {
          refuse('REFERENCE_UNSAFE_PATH')
        }
        io.writeFileSync(fd, bytes)
        io.fsyncSync(fd)
        const written = io.fstatSync(fd, { bigint: true }), final = inspect(target, false)
        if (!sameFile(created, written) || !written.isFile() || written.nlink !== 1n ||
            written.size !== BigInt(bytes.length) || !sameFile(created, final) ||
            final.size !== BigInt(bytes.length)) refuse('REFERENCE_FILE_CHANGED')
      } catch (error) { failure = { error } }
      try { io.closeSync(fd) } catch (error) { if (!failure) failure = { error } }
      if (failure) throw failure.error
    }

    function checkContents(directory) {
      const entries = io.readdirSync(directory).sort()
      if (entries.length !== 3 || entries.join(',') !== 'committed,complete.json,references.json') {
        refuse('REFERENCE_INCOMPLETE')
      }
    }

    function readSnapshot(id) {
      if (typeof id !== 'string' || id.length !== 64 || !ID.test(id)) refuse('REFERENCE_INVALID_ID')
      checkRoot()
      const directory = path.join(root, 'public-reference-v1-' + id)
      const identity = checkDirectory(directory)
      checkContents(directory)
      const marker = path.join(directory, 'committed'), markerIdentity = inspect(marker, true)
      if (io.readdirSync(marker).length !== 0) refuse('REFERENCE_CONFLICT')
      const completed = readFile(path.join(directory, 'complete.json'), 512)
      const bytes = readFile(path.join(directory, 'references.json'), MAX_SNAPSHOT_BYTES)
      let ids
      try {
        const record = JSON.parse(bytes.toString('utf8'))
        ids = copyIds(record.ids)
        if (!bytes.equals(encode(ids))) refuse('REFERENCE_CONFLICT')
      } catch { refuse('REFERENCE_CONFLICT') }
      if (snapshotId(bytes) !== id || !completed.equals(receipt(id, bytes))) refuse('REFERENCE_CONFLICT')
      checkDirectory(directory, identity)
      if (!sameFile(markerIdentity, inspect(marker, true)) || io.readdirSync(marker).length !== 0) {
        refuse('REFERENCE_CONFLICT')
      }
      checkContents(directory)
      return Object.freeze(ids)
    }

    return Object.freeze({
      put(input) {
        return guarded(() => {
          const ids = copyIds(input), bytes = encode(ids)
          if (bytes.length > MAX_SNAPSHOT_BYTES) refuse('REFERENCE_INVALID_LENGTH')
          const id = snapshotId(bytes)
          checkRoot()
          const directory = path.join(root, 'public-reference-v1-' + id)
          let created = false
          try { io.mkdirSync(directory, { mode: 0o700 }); created = true } catch (error) {
            const code = error && typeof error === 'object' && !isProxy(error)
              ? Object.getOwnPropertyDescriptor(error, 'code') : null
            if (!code || !Object.hasOwn(code, 'value') || code.value !== 'EEXIST') throw error
          }
          if (created) {
            const identity = checkDirectory(directory)
            writeFile(path.join(directory, 'references.json'), bytes)
            checkDirectory(directory, identity)
            writeFile(path.join(directory, 'complete.json'), receipt(id, bytes))
            checkDirectory(directory, identity)
            io.mkdirSync(path.join(directory, 'committed'), { mode: 0o700 })
            checkDirectory(directory, identity)
          }
          if (!encode(readSnapshot(id)).equals(bytes)) refuse('REFERENCE_CONFLICT')
          return id
        })
      },
      get(id) { return guarded(() => readSnapshot(id)) },
    })
  })
}

module.exports = { createPublicReferenceStore, MAX_IDS, MAX_SNAPSHOT_BYTES }
