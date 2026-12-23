const { randomBytes } = require('node:crypto')
const { PublicKey, crypto } = require('bitcore-lib-xec')
const {
  paidSendOwnerId,
  paidSendOwnerChallenge,
  paidSendWalletId,
} = require('../src/cashweb/relay/paid-send-owner.cjs')

const challengeLifetimeMs = 60_000
const capabilityLifetimeMs = 20 * 60_000
const compressedPublicKey = /^(02|03)[0-9a-f]{64}$/
const derSignature = /^[0-9a-f]{16,144}$/
const addressNetworks = new Map([
  ['livenet', 'livenet'],
  ['xec-livenet', 'livenet'],
  ['xec-mainnet', 'livenet'],
  ['testnet', 'testnet'],
  ['xec-testnet', 'testnet'],
])

function validateOwner(request) {
  if (!request || typeof request !== 'object' ||
    typeof request.address !== 'string' || request.address.length > 128 ||
    typeof request.relayUrl !== 'string' || request.relayUrl.length > 2048 ||
    !addressNetworks.has(request.network)) {
    throw new Error('Invalid paid-send owner')
  }
  let url
  try {
    url = new URL(request.relayUrl)
  } catch {
    throw new Error('Invalid paid-send relay URL')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username || url.password || url.hash) {
    throw new Error('Invalid paid-send relay URL')
  }
  const network = addressNetworks.get(request.network)
  return {
    address: request.address,
    network,
    owner: paidSendOwnerId(request.address, request.network, request.relayUrl),
    wallet: paidSendWalletId(request.address, network),
  }
}

function createPaidSendAdmission(now = Date.now) {
  const frames = new WeakMap()
  return {
    challenge(frame, request) {
      const owner = validateOwner(request)
      const nonce = randomBytes(32).toString('hex')
      frames.set(frame, { challenge: { ...owner, nonce, expires: now() + challengeLifetimeMs } })
      return { owner: owner.owner, nonce }
    },
    authenticate(frame, proof) {
      const state = frames.get(frame)
      const challenge = state?.challenge
      if (!challenge) throw new Error('Paid-send owner proof is unavailable')
      // Each challenge is consumed by its first authentication attempt.
      delete state.challenge

      let valid = false
      try {
        if (now() >= challenge.expires ||
          !proof ||
          typeof proof.publicKey !== 'string' ||
          !compressedPublicKey.test(proof.publicKey) ||
          typeof proof.signature !== 'string' ||
          !derSignature.test(proof.signature)) {
          throw new Error()
        }
        const key = PublicKey.fromBuffer(Buffer.from(proof.publicKey, 'hex'))
        valid = key.toAddress(challenge.network).toCashAddress() === challenge.address &&
          crypto.ECDSA.verify(
            paidSendOwnerChallenge(challenge.owner, challenge.nonce),
            crypto.Signature.fromString(proof.signature),
            key,
          )
      } catch {
        valid = false
      }
      if (!valid) throw new Error('Paid-send owner proof was refused')
      const token = randomBytes(32).toString('hex')
      state.capability = {
        token, owner: challenge.owner, wallet: challenge.wallet,
        expires: now() + capabilityLifetimeMs,
      }
      return token
    },
    requireOwner(frame, token) {
      const capability = frames.get(frame)?.capability
      if (!capability || capability.token !== token || now() >= capability.expires) {
        throw new Error('Paid-send owner authorization expired or unavailable')
      }
      return capability
    },
    revoke(frame) {
      frames.delete(frame)
    },
  }
}

module.exports = { createPaidSendAdmission }
