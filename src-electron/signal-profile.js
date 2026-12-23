const { randomInt } = require('crypto')
const { createStagedSignalStore, identityKey } = require('./signal-store')
const {
  parsePublicBundle,
  serializePublicBundle,
} = require('./signal-profile-bundle')

const MAX_REGISTRATION_ID = 16380
const provisioning = new WeakMap()

function publicProfileKey(identityId) {
  if (typeof identityId !== 'string' || !identityId) {
    throw new Error('Invalid Signal identity id')
  }

  return 'signal-profile/' + Buffer.from(identityId).toString('base64url')
}

async function provisionSignalProfile({ signal, privateState, identityId }) {
  let active = provisioning.get(privateState)
  if (!active) {
    active = new Map()
    provisioning.set(privateState, active)
  }
  let pending = active.get(identityId)
  if (!pending) {
    pending = provision({ signal, privateState, identityId }).finally(() => {
      active.delete(identityId)
    })
    active.set(identityId, pending)
  }
  return parsePublicBundle(await pending)
}

async function provision({ signal, privateState, identityId }) {
  const profileKey = publicProfileKey(identityId)
  const localKey = identityKey(identityId)
  const existing = await privateState.get(profileKey)
  let localIdentity = await privateState.get(localKey)
  if (existing) {
    if (typeof existing.bundle !== 'string' || !localIdentity) {
      throw new Error('Invalid stored Signal profile bundle')
    }
    const serialized = Buffer.from(existing.bundle, 'base64')
    const bundle = parsePublicBundle(serialized)
    const identity = signal.PrivateKey.deserialize(Buffer.from(localIdentity.privateKey, 'base64'))
    if (bundle.registrationId !== localIdentity.registrationId ||
      !bundle.identityKey.equals(Buffer.from(identity.getPublicKey().serialize()))) {
      throw new Error('Stored Signal profile does not match its identity')
    }
    return serialized
  }

  const operations = []
  if (!localIdentity) {
    const identity = signal.PrivateKey.generate()
    localIdentity = {
      privateKey: Buffer.from(identity.serialize()).toString('base64'),
      registrationId: randomInt(1, MAX_REGISTRATION_ID + 1),
    }
    operations.push({ type: 'put', key: localKey, value: localIdentity })
  }

  const staged = await createStagedSignalStore({
    signal,
    privateState,
    identityId,
    initialIdentity: localIdentity,
  })
  let commitStarted = false
  try {
    const identity = await staged.store.getIdentityKey()
    const preKey = signal.PrivateKey.generate()
    const signedPreKey = signal.PrivateKey.generate()
    const kyberPreKey = signal.KEMKeyPair.generate()
    const signedPreKeySignature = identity.sign(
      signedPreKey.getPublicKey().serialize(),
    )
    const kyberPreKeySignature = identity.sign(
      kyberPreKey.getPublicKey().serialize(),
    )

    await staged.store.savePreKey(
      1,
      signal.PreKeyRecord.new(1, preKey.getPublicKey(), preKey),
    )
    await staged.store.saveSignedPreKey(
      2,
      signal.SignedPreKeyRecord.new(
        2,
        Date.now(),
        signedPreKey.getPublicKey(),
        signedPreKey,
        signedPreKeySignature,
      ),
    )
    await staged.store.saveKyberPreKey(
      3,
      signal.KyberPreKeyRecord.new(
        3,
        Date.now(),
        kyberPreKey,
        kyberPreKeySignature,
      ),
    )

    const bundle = {
      registrationId: localIdentity.registrationId,
      deviceId: 1,
      identityKey: Buffer.from(identity.getPublicKey().serialize()),
      preKey: {
        id: 1,
        publicKey: Buffer.from(preKey.getPublicKey().serialize()),
      },
      signedPreKey: {
        id: 2,
        publicKey: Buffer.from(signedPreKey.getPublicKey().serialize()),
        signature: Buffer.from(signedPreKeySignature),
      },
      kyberPreKey: {
        id: 3,
        publicKey: Buffer.from(kyberPreKey.getPublicKey().serialize()),
        signature: Buffer.from(kyberPreKeySignature),
      },
    }
    const serialized = serializePublicBundle(bundle)
    operations.push({
      type: 'put',
      key: profileKey,
      value: { bundle: serialized.toString('base64') },
    })
    commitStarted = true
    await staged.commit(operations)
    return serialized
  } catch (error) {
    if (!commitStarted) staged.discard()
    throw error
  }
}

module.exports = {
  provisionSignalProfile,
  publicProfileKey,
}
