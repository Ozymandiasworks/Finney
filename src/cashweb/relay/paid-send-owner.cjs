const { crypto } = require('bitcore-lib-xec')

function digest(value) {
  return crypto.Hash.sha256(Buffer.from(JSON.stringify(value), 'utf8'))
}

function paidSendOwnerId(address, network, relayUrl) {
  return digest([address, network, relayUrl]).toString('hex')
}

function paidSendWalletId(address, network) {
  return digest(['finney/paid-send-wallet/v1', address, network]).toString('hex')
}

function paidSendOwnerChallenge(owner, nonce) {
  return digest(['finney/paid-send-owner/v1', owner, nonce])
}

module.exports = { paidSendOwnerId, paidSendOwnerChallenge, paidSendWalletId }
