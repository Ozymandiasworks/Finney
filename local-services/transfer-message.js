'use strict'

const assert = require('node:assert/strict')
const { Address } = require('bitcore-lib-xec')
const { MessagePage } = require('../src/cashweb/relay/relay_pb')
const { relayPort } = require('../src/utils/network-services')(true)
const { collectEnvelope, publishCandidate, loadCandidate, reviewTransferFee, loadTransfer, receiveTransfer } = require('./paid-message-transfer')

function localTransferRelay(port = Number(process.env.FINNEY_RELAY_PORT || relayPort)) {
  assert(Number.isInteger(port) && port > 0 && port <= 65535)
  const url = 'http://127.0.0.1:' + port
  const request = async (route, options = {}) => {
    const response = await fetch(url + route, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) })
    if (!response.ok) throw Error('Local Finney relay returned HTTP ' + response.status)
    return response
  }
  return {
    url,
    async getMessages(address) {
      const token = require('../scripts/local-development-token')({ create: false })
      const response = await request('/messages/' + address, { headers: { Authorization: token } })
      return MessagePage.deserializeBinary(new Uint8Array(await response.arrayBuffer()))
    },
    validateMessages(address, set) {
      return request('/validate/messages/' + address, { method: 'PUT', body: Buffer.from(set.serializeBinary()) })
    },
    pushMessages(address, set) {
      return request('/messages/' + address, { method: 'PUT', body: Buffer.from(set.serializeBinary()) })
    },
  }
}

async function publicTestnetReader() {
  const { ChronikClient } = require('chronik-client')
  const { chronikUrl } = require('../src/utils/network-services')(true)
  const chain = new ChronikClient([chronikUrl])
  const genesis = await chain.block(0)
  assert.equal(genesis.blockInfo.hash, '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943')
  return chain
}

function displayPaymentQuote(quote) {
  const amount = sats => (sats / 100n).toString() + '.' + (sats % 100n).toString().padStart(2, '0')
  const stamp = BigInt(quote.stampSats)
  const fee = BigInt(quote.feeSats)
  return { ...quote, stampTestXec: amount(stamp), feeTestXec: amount(fee), totalTestXec: amount(stamp + fee) }
}

async function main(args) {
  const [action, directory, sender, recipient, txid] = args
  if (args.length !== 5 || !['collect', 'deliver', 'review-fee'].includes(action)) {
    throw Error('Use collect, deliver or review-fee, followed by the queue directory, sender, recipient and transaction ID')
  }
  for (const address of [sender, recipient]) {
    assert(address.startsWith('ectest:') && new Address(address).toCashAddress() === address, 'Expected a testnet address')
  }
  assert.match(txid, /^[0-9a-f]{64}$/)
  const expected = { sender, recipient, txid }
  const relay = localTransferRelay()
  if (action === 'collect') {
    await publishCandidate(directory, expected, await collectEnvelope(relay, expected))
  } else if (action === 'review-fee') {
    const chain = await publicTestnetReader()
    const quote = await reviewTransferFee(chain, relay, expected, await loadCandidate(directory, txid))
    return { action, network: 'public-testnet', ...displayPaymentQuote(quote), observedAt: new Date().toISOString() }
  } else {
    const { envelope, receipt } = await loadTransfer(directory, txid)
    await receiveTransfer(relay, expected, envelope, receipt)
  }
  return { action, txid }
}
module.exports = { localTransferRelay, publicTestnetReader, displayPaymentQuote }

if (require.main === module) {
  main(process.argv.slice(2)).then(result => console.log(JSON.stringify(result))).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
