const { Buffer } = require('node:buffer')

function unavailable() {
  const error = new Error('PEER_PREPARATION_UNAVAILABLE')
  error.code = 'PEER_PREPARATION_UNAVAILABLE'
  throw error
}

function createPeerBootstrap({ signal, createEphemeralClient, createPeerPreparationAdapter,
  createArtifactStore, senderRoot, recipientRoot, runId }) {
  if ((typeof process.type !== 'undefined' && process.type !== 'browser') ||
      typeof signal?.ProtocolAddress?.new !== 'function' ||
      typeof createEphemeralClient !== 'function' || typeof createPeerPreparationAdapter !== 'function' ||
      typeof createArtifactStore !== 'function' || typeof senderRoot !== 'string' ||
      typeof recipientRoot !== 'string' || senderRoot.toLowerCase() === recipientRoot.toLowerCase() ||
      typeof runId !== 'string' || !/^[0-9a-f]{32}$/.test(runId)) unavailable()

  let sender = null
  let recipient = null
  let adapter = null
  let started = false
  let pending = false
  let closed = false

  function cleanup() {
    if (pending) return
    const ownedAdapter = adapter
    const ownedSender = sender
    const ownedRecipient = recipient
    adapter = null
    sender = null
    recipient = null
    if (ownedAdapter) {
      try { ownedAdapter.close() } catch (_) {}
      return
    }
    try { if (ownedSender) ownedSender.close() } catch (_) {}
    try { if (ownedRecipient && ownedRecipient !== ownedSender) ownedRecipient.close() } catch (_) {}
  }

  function close() {
    closed = true
    cleanup()
  }

  function active() { if (closed) unavailable() }

  async function start() {
    if (closed || started) unavailable()
    started = true
    pending = true
    try {
      const senderAddress = signal.ProtocolAddress.new('fixture-a-' + runId, 1)
      const recipientAddress = signal.ProtocolAddress.new('fixture-b-' + runId, 1)
      const senderStore = createArtifactStore({ root: senderRoot, network: 'xec-regtest', profile: 'client-a' })
      const recipientStore = createArtifactStore({ root: recipientRoot, network: 'xec-regtest', profile: 'client-b' })
      if (senderStore === recipientStore || senderAddress === recipientAddress) unavailable()
      active()
      sender = await createEphemeralClient({ signal, address: senderAddress, artifactStore: senderStore })
      active()
      if (!sender) unavailable()
      recipient = await createEphemeralClient({ signal, address: recipientAddress, artifactStore: recipientStore })
      active()
      if (!sender || !recipient || sender === recipient) unavailable()

      const senderBundle = sender.publicBundle
      const senderPin = Buffer.from(senderBundle.identityKey)
      const recipientBundle = recipient.publicBundle
      const recipientPin = Buffer.from(recipientBundle.identityKey)
      if (senderPin.length !== 33 || recipientPin.length !== 33 || senderPin.equals(recipientPin)) unavailable()
      await sender.bindPeer({ address: recipientAddress, bundle: recipientBundle, expectedIdentityKey: recipientPin })
      active()
      await recipient.bindPeer({ address: senderAddress, bundle: senderBundle, expectedIdentityKey: senderPin })
      active()
      const preparedAdapter = createPeerPreparationAdapter({ sender, recipient })
      if (!preparedAdapter || typeof preparedAdapter.prepare !== 'function' ||
          typeof preparedAdapter.close !== 'function') unavailable()
      adapter = preparedAdapter
      sender = null
      recipient = null
      active()
      return adapter
    } catch (_) {
      closed = true
      unavailable()
    } finally {
      pending = false
      if (closed) cleanup()
    }
  }

  return Object.freeze({ start, close })
}

module.exports = { createPeerBootstrap }
