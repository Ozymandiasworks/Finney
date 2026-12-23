const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { isProxy } = require('node:util').types

const MAX_ARTIFACT_BYTES = 1024 * 1024
const ID = /^[0-9a-f]{64}$/

function refuse(code) {
  const error = new Error(code)
  error.code = code
  throw error
}

function createArtifactStore(options, io = fs) {
  if (process.type && process.type !== 'browser') refuse('ARTIFACT_MAIN_REQUIRED')
  const { root: suppliedRoot, network, profile } = options || {}
  if (!['xec-testnet', 'xec-regtest'].includes(network) ||
      !['client-a', 'client-b'].includes(profile) ||
      typeof suppliedRoot !== 'string' || !path.isAbsolute(suppliedRoot)) {
    refuse('ARTIFACT_INVALID_CONTEXT')
  }
  const root = path.resolve(suppliedRoot)
  const prefix = Buffer.from(`finney-encrypted-artifact-v1\0${network}\0${profile}\0`)
  const samePath = (a, b) => process.platform === 'win32'
    ? a.toLowerCase() === b.toLowerCase() : a === b
  const sameFile = (a, b) => a.dev === b.dev && a.ino === b.ino
  const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
  const artifactId = bytes => crypto.createHash('sha256').update(prefix).update(bytes).digest('hex')

  function guarded(operation) {
    try { return operation() } catch (error) {
      if (typeof error.code === 'string' && error.code.startsWith('ARTIFACT_')) throw error
      refuse('ARTIFACT_IO_FAILED')
    }
  }

  function inspect(target, directory) {
    const info = io.lstatSync(target, { bigint: true })
    if (info.isSymbolicLink() || (directory ? !info.isDirectory() :
      (!info.isFile() || info.nlink !== 1n)) || info.ino === 0n ||
      !samePath(io.realpathSync.native(target), path.resolve(target))) {
      refuse('ARTIFACT_UNSAFE_PATH')
    }
    return info
  }

  const rootIdentity = guarded(() => {
    let current = root
    while (true) {
      inspect(current, true)
      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
    return inspect(root, true)
  })

  function checkRoot() {
    if (!sameFile(rootIdentity, inspect(root, true))) refuse('ARTIFACT_ROOT_CHANGED')
  }

  function checkDirectory(directory, identity) {
    checkRoot()
    const current = inspect(directory, true)
    if (identity && !sameFile(identity, current)) refuse('ARTIFACT_DIRECTORY_CHANGED')
    return current
  }

  function readFile(target, maximum) {
    const before = inspect(target, false)
    if (before.size < 1n || before.size > BigInt(maximum)) refuse('ARTIFACT_INVALID_LENGTH')
    const fd = io.openSync(target, io.constants.O_RDONLY | (io.constants.O_NOFOLLOW || 0))
    let bytes
    try {
      const opened = io.fstatSync(fd, { bigint: true })
      if (!sameFile(before, opened) || !opened.isFile() || opened.nlink !== 1n ||
          opened.size !== before.size) refuse('ARTIFACT_FILE_CHANGED')
      bytes = Buffer.alloc(Number(before.size))
      let offset = 0
      while (offset < bytes.length) {
        const count = io.readSync(fd, bytes, offset, bytes.length - offset, offset)
        if (count <= 0) refuse('ARTIFACT_INCOMPLETE')
        offset += count
      }
      const after = io.fstatSync(fd, { bigint: true })
      if (!sameFile(before, after) || after.size !== before.size || after.nlink !== 1n ||
          !sameFile(before, inspect(target, false))) refuse('ARTIFACT_FILE_CHANGED')
    } finally { io.closeSync(fd) }
    return bytes
  }

  function writeFile(target, bytes) {
    const fd = io.openSync(target, 'wx', 0o600)
    let failure
    try {
      const created = io.fstatSync(fd, { bigint: true })
      if (!created.isFile() || created.nlink !== 1n || created.size !== 0n) {
        refuse('ARTIFACT_UNSAFE_PATH')
      }
      io.writeFileSync(fd, bytes)
      io.fsyncSync(fd)
      const written = io.fstatSync(fd, { bigint: true })
      if (!sameFile(created, written) || written.nlink !== 1n ||
          written.size !== BigInt(bytes.length) ||
          !sameFile(created, inspect(target, false))) refuse('ARTIFACT_FILE_CHANGED')
    } catch (error) { failure = error }
    try { io.closeSync(fd) } catch (error) { if (!failure) failure = error }
    if (failure) throw failure
  }

  function receipt(id, bytes) {
    return Buffer.from(JSON.stringify({ version: 1, purpose: 'encrypted-message-artifact',
      network, profile, id, length: bytes.length, sha256: digest(bytes) }))
  }

  function readArtifact(id) {
    if (typeof id !== 'string' || id.length !== 64 || !ID.test(id)) {
      refuse('ARTIFACT_INVALID_ID')
    }
    checkRoot()
    const directory = path.join(root, id)
    const identity = checkDirectory(directory)
    const entries = io.readdirSync(directory).sort()
    if (entries.length !== 3 || entries.join(',') !== 'committed,complete.json,payload.bin') {
      refuse('ARTIFACT_INCOMPLETE')
    }
    const committed = path.join(directory, 'committed')
    inspect(committed, true)
    if (io.readdirSync(committed).length !== 0) refuse('ARTIFACT_CONFLICT')
    const completed = readFile(path.join(directory, 'complete.json'), 512)
    const bytes = readFile(path.join(directory, 'payload.bin'), MAX_ARTIFACT_BYTES)
    if (artifactId(bytes) !== id || !completed.equals(receipt(id, bytes))) {
      refuse('ARTIFACT_CONFLICT')
    }
    checkDirectory(directory, identity)
    return bytes
  }

  return Object.freeze({
    put(input) {
      return guarded(() => {
        if (!Buffer.isBuffer(input) || input.length < 1 || input.length > MAX_ARTIFACT_BYTES ||
            (typeof SharedArrayBuffer !== 'undefined' && input.buffer instanceof SharedArrayBuffer)) {
          refuse('ARTIFACT_INVALID_BYTES')
        }
        const bytes = Buffer.from(input)
        const id = artifactId(bytes)
        checkRoot()
        const directory = path.join(root, id)
        let created = false
        try { io.mkdirSync(directory, { mode: 0o700 }); created = true } catch (error) {
          if (error.code !== 'EEXIST') throw error
        }
        if (created) {
          const identity = checkDirectory(directory)
          writeFile(path.join(directory, 'payload.bin'), bytes)
          checkDirectory(directory, identity)
          writeFile(path.join(directory, 'complete.json'), receipt(id, bytes))
          checkDirectory(directory, identity)
          io.mkdirSync(path.join(directory, 'committed'), { mode: 0o700 })
          checkDirectory(directory, identity)
        }
        if (!readArtifact(id).equals(bytes)) refuse('ARTIFACT_CONFLICT')
        return id
      })
    },
    get(id) { return guarded(() => readArtifact(id)) },
    inspectCommitted(ids) {
      return guarded(() => {
        if (isProxy(ids) || !Array.isArray(ids) ||
            Object.getPrototypeOf(ids) !== Array.prototype) refuse('ARTIFACT_INVALID_IDS')
        const descriptors = Object.getOwnPropertyDescriptors(ids)
        const length = descriptors.length.value
        if (length > 20 || Reflect.ownKeys(descriptors).length !== length + 1) {
          refuse('ARTIFACT_INVALID_IDS')
        }
        const requested = []
        const seen = new Set()
        for (let index = 0; index < length; index += 1) {
          if (!Object.hasOwn(descriptors, index)) refuse('ARTIFACT_INVALID_IDS')
          const descriptor = descriptors[index]
          if (!Object.hasOwn(descriptor, 'value') ||
              typeof descriptor.value !== 'string' || descriptor.value.length !== 64 ||
              !ID.test(descriptor.value) || seen.has(descriptor.value)) {
            refuse('ARTIFACT_INVALID_IDS')
          }
          seen.add(descriptor.value)
          requested.push(descriptor.value)
        }
        return Object.freeze(requested.map(id => {
          const bytes = readArtifact(id)
          return Object.freeze({ id, ciphertextBytes: bytes.length, state: 'COMMITTED_CIPHERTEXT' })
        }))
      })
    },
  })
}

module.exports = { createArtifactStore, MAX_ARTIFACT_BYTES }
