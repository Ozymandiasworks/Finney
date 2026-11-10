const { createMemoryState } = require('./memory-state')
const { encodeTextPayload, decodeTextPayload, MAX_PAYLOAD_BYTES } = require('./text-payload')
const { provisionSignalProfile } = require('../../src-electron/signal-profile')
const { createStagedSignalStore } = require('../../src-electron/signal-store')
const {
  parsePublicBundle, serializePublicBundle, toPreKeyBundle,
} = require('../../src-electron/signal-profile-bundle')

const MAX_CIPHERTEXT_BYTES = 1024 * 1024
const MAX_OPERATIONS = 20
const MAX_READS = 20
const ID = /^[0-9a-f]{64}$/

class EphemeralClientError extends Error {
  constructor(code) {
    super(code)
    this.name = 'EphemeralClientError'
    this.code = code
  }
}

function refuse(code) { throw new EphemeralClientError(code) }

function copyBytes(value, maximum, code) {
  if (!(value instanceof Uint8Array) || !value.byteLength || value.byteLength > maximum ||
      value.buffer instanceof SharedArrayBuffer) refuse(code)
  return Buffer.from(value)
}

async function createEphemeralClient({ signal, address, artifactStore } = {}) {
  if (process.type && process.type !== 'browser') refuse('SESSION_MAIN_REQUIRED')
  if (!signal || signal.CiphertextMessageType?.PreKey !== 3 ||
      signal.CiphertextMessageType?.Whisper !== 2 ||
      typeof artifactStore?.put !== 'function' || typeof artifactStore?.get !== 'function') {
    refuse('SESSION_INVALID_DEPENDENCY')
  }

  function copyAddress(value) {
    try {
      if (!(value instanceof signal.ProtocolAddress)) refuse('SESSION_INVALID_ADDRESS')
      const name = value.name()
      if (typeof name !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(name)) {
        refuse('SESSION_INVALID_ADDRESS')
      }
      const copied = signal.ProtocolAddress.new(name, 1)
      if (copied.toString() !== value.toString()) refuse('SESSION_INVALID_ADDRESS')
      return copied
    } catch (_) { refuse('SESSION_INVALID_ADDRESS') }
  }

  let localAddress = copyAddress(address)
  const identityId = localAddress.toString()
  let privateState = createMemoryState()
  let artifacts = Object.freeze({
    put: artifactStore.put.bind(artifactStore),
    get: artifactStore.get.bind(artifactStore),
  })
  let publicBundleBytes
  let peer = null
  let lifecycle = 'open'
  let pending = false
  let operations = 0
  let reads = 0

  function dropReferences() {
    if (privateState) privateState.close()
    privateState = null
    peer = null
    localAddress = null
    publicBundleBytes = null
    artifacts = null
  }

  function fault() {
    lifecycle = 'faulted'
    dropReferences()
  }

  function active() {
    if (lifecycle === 'faulted') refuse('SESSION_FAULTED')
    if (lifecycle === 'closed') refuse('SESSION_CLOSED')
  }

  function bound() {
    if (!peer) refuse('SESSION_PEER_REQUIRED')
  }

  async function run(kind, operation) {
    active()
    if (pending) refuse('SESSION_BUSY')
    if (kind === 'operation') {
      if (operations >= MAX_OPERATIONS) refuse('SESSION_OPERATION_LIMIT')
      operations += 1
    }
    if (kind === 'read') {
      if (reads >= MAX_READS) refuse('SESSION_READ_LIMIT')
      reads += 1
    }
    pending = true
    try { return await operation() } finally { pending = false }
  }

  function matchesAddress(value) {
    return value instanceof signal.ProtocolAddress &&
      value.toString() === peer.address.toString()
  }

  function matchesIdentity(value, key) {
    try {
      return matchesAddress(value) &&
        copyBytes(key.serialize(), 33, 'SESSION_PEER_MISMATCH').equals(peer.pin)
    } catch (_) { return false }
  }

  async function stagedStore() {
    const staged = await createStagedSignalStore({ signal, privateState, identityId })
    // createStagedSignalStore creates this prototype anew for each adapter.
    const prototype = Object.getPrototypeOf(staged.store)
    const getIdentity = prototype.getIdentity
    const saveIdentity = prototype.saveIdentity
    const getSession = prototype.getSession
    const saveSession = prototype.saveSession
    prototype.isTrustedIdentity = async function (remote, key) {
      return matchesIdentity(remote, key)
    }
    prototype.getIdentity = async function (remote) {
      if (!matchesAddress(remote)) refuse('SESSION_PEER_MISMATCH')
      const known = await getIdentity.call(this, remote)
      if (known && !matchesIdentity(remote, known)) refuse('SESSION_PEER_MISMATCH')
      return known
    }
    prototype.saveIdentity = async function (remote, key) {
      if (!matchesIdentity(remote, key)) refuse('SESSION_PEER_MISMATCH')
      return saveIdentity.call(this, remote, key)
    }
    prototype.getSession = async function (remote) {
      if (!matchesAddress(remote)) refuse('SESSION_PEER_MISMATCH')
      return getSession.call(this, remote)
    }
    prototype.saveSession = async function (remote, record) {
      if (!matchesAddress(remote)) refuse('SESSION_PEER_MISMATCH')
      return saveSession.call(this, remote, record)
    }
    return staged
  }

  function discard(staged) {
    if (staged) {
      try { staged.discard() } catch (_) {}
    }
  }

  function validType(type) {
    return type === signal.CiphertextMessageType.PreKey ||
      type === signal.CiphertextMessageType.Whisper
  }

  async function storeExact(bytes) {
    try {
      const id = await artifacts.put(Buffer.from(bytes))
      if (typeof id !== 'string' || id.length !== 64 || !ID.test(id)) {
        refuse('SESSION_ARTIFACT_UNAVAILABLE')
      }
      const reopened = copyBytes(await artifacts.get(id), MAX_CIPHERTEXT_BYTES,
        'SESSION_ARTIFACT_UNAVAILABLE')
      if (!reopened.equals(bytes)) refuse('SESSION_ARTIFACT_UNAVAILABLE')
      return { id, bytes: reopened }
    } catch (_) { refuse('SESSION_ARTIFACT_UNAVAILABLE') }
  }

  try {
    const bundle = await provisionSignalProfile({ signal, privateState, identityId })
    publicBundleBytes = serializePublicBundle(bundle)
  } catch (_) {
    dropReferences()
    refuse('SESSION_PROVISION_FAILED')
  }

  return Object.freeze({
    get publicBundle() {
      active()
      return parsePublicBundle(publicBundleBytes)
    },

    bindPeer(options) {
      return run('bind', async () => {
        if (peer) refuse('SESSION_PEER_ALREADY_BOUND')
        try {
          if (!options || typeof options !== 'object' || Array.isArray(options)) {
            refuse('SESSION_INVALID_PEER')
          }
          const { address: remote, bundle, expectedIdentityKey } = options
          const copiedAddress = copyAddress(remote)
          if (copiedAddress.toString() === localAddress.toString()) {
            refuse('SESSION_INVALID_PEER')
          }
          const pin = copyBytes(expectedIdentityKey, 33, 'SESSION_INVALID_PEER')
          const copiedBundle = parsePublicBundle(serializePublicBundle(bundle))
          if (pin.length !== 33 || !copiedBundle.identityKey.equals(pin)) {
            refuse('SESSION_PEER_MISMATCH')
          }
          // Verify embedded signatures only after comparing the independent fixture pin.
          toPreKeyBundle(signal, copiedBundle)
          peer = { address: copiedAddress, bundle: copiedBundle, pin }
        } catch (error) {
          if (error instanceof EphemeralClientError) throw error
          refuse('SESSION_INVALID_PEER')
        }
      })
    },

    prepareText(text) {
      return run('operation', async () => {
        bound()
        let payload
        try { payload = encodeTextPayload(text) } catch (_) { refuse('SESSION_INVALID_TEXT') }
        let staged
        let encryptionStarted = false
        try {
          staged = await stagedStore()
          if (!(await staged.store.getSession(peer.address))) {
            await signal.processPreKeyBundle(toPreKeyBundle(signal, peer.bundle),
              peer.address, localAddress, staged.store, staged.store)
          }
          encryptionStarted = true
          const ciphertext = await signal.signalEncrypt(payload, peer.address, localAddress,
            staged.store, staged.store)
          const type = ciphertext.type()
          if (!validType(type)) refuse('SESSION_INVALID_NATIVE_TYPE')
          const bytes = copyBytes(ciphertext.serialize(), MAX_CIPHERTEXT_BYTES,
            'SESSION_INVALID_CIPHERTEXT')
          const stored = await storeExact(bytes)
          const key = `prepared/${stored.id}`
          if (await privateState.get(key)) refuse('SESSION_DUPLICATE_PREPARATION')
          const record = { id: stored.id, type, length: bytes.length }
          await staged.commit([{ type: 'put', key, value: record }])
          staged = null
          return Object.freeze({ ...record })
        } catch (error) {
          discard(staged)
          if (encryptionStarted) {
            fault()
            refuse('SESSION_SENDER_FAULTED')
          }
          if (error instanceof EphemeralClientError) throw error
          refuse('SESSION_PREPARE_FAILED')
        }
      })
    },

    readPrepared(id) {
      return run('read', async () => {
        if (typeof id !== 'string' || id.length !== 64 || !ID.test(id)) {
          refuse('SESSION_UNKNOWN_PREPARATION')
        }
        const record = await privateState.get(`prepared/${id}`)
        if (!record) refuse('SESSION_UNKNOWN_PREPARATION')
        try {
          const bytes = copyBytes(await artifacts.get(id), MAX_CIPHERTEXT_BYTES,
            'SESSION_ARTIFACT_UNAVAILABLE')
          if (!validType(record.type) || bytes.length !== record.length) {
            refuse('SESSION_ARTIFACT_UNAVAILABLE')
          }
          return Object.freeze({ type: record.type, bytes })
        } catch (_) { refuse('SESSION_ARTIFACT_UNAVAILABLE') }
      })
    },

    receive(packet) {
      return run('operation', async () => {
        bound()
        let type
        let bytes
        try {
          if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
            refuse('SESSION_INVALID_PACKET')
          }
          type = packet.type
          if (!validType(type)) refuse('SESSION_INVALID_PACKET')
          bytes = copyBytes(packet.bytes, MAX_CIPHERTEXT_BYTES, 'SESSION_INVALID_PACKET')
        } catch (_) { refuse('SESSION_INVALID_PACKET') }
        let staged
        let commitStarted = false
        try {
          const stored = await storeExact(bytes)
          const key = `accepted/${stored.id}`
          if (await privateState.get(key)) refuse('SESSION_REPLAY')
          staged = await stagedStore()
          let plaintext
          try {
            plaintext = type === signal.CiphertextMessageType.PreKey
              ? await signal.signalDecryptPreKey(
                signal.PreKeySignalMessage.deserialize(stored.bytes), peer.address, localAddress,
                staged.store, staged.store, staged.store, staged.store, staged.store)
              : await signal.signalDecrypt(signal.SignalMessage.deserialize(stored.bytes),
                peer.address, localAddress, staged.store, staged.store)
          } catch (_) { refuse('SESSION_AUTHENTICATION_FAILED') }
          let text
          try {
            text = decodeTextPayload(copyBytes(plaintext, MAX_PAYLOAD_BYTES,
              'SESSION_INVALID_PAYLOAD'))
          } catch (_) { refuse('SESSION_INVALID_PAYLOAD') }
          commitStarted = true
          await staged.commit([{ type: 'put', key, value: { id: stored.id, type } }])
          staged = null
          return text
        } catch (error) {
          discard(staged)
          if (commitStarted) {
            fault()
            refuse('SESSION_RECEIVER_FAULTED')
          }
          if (error instanceof EphemeralClientError) throw error
          refuse('SESSION_RECEIVE_FAILED')
        }
      })
    },

    close() {
      if (pending) refuse('SESSION_BUSY')
      if (lifecycle === 'closed') return
      lifecycle = 'closed'
      dropReferences()
    },
  })
}

module.exports = { createEphemeralClient }
