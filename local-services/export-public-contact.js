'use strict'

const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const path = require('node:path')
const { Address } = require('bitcore-lib-xec')
const { publishOnce } = require('./paid-message-transfer')
const network = require('../src/utils/network-services')(true)

async function exportPublicContact(directory, address, ports = {}) {
  assert(address.startsWith('ectest:') && new Address(address).toCashAddress() === address, 'Expected a testnet address')
  async function getRecord(port, route) {
    port = Number(port)
    assert(Number.isInteger(port) && port > 0 && port <= 65535)
    const response = await fetch('http://127.0.0.1:' + port + route + address, {
      redirect: 'error', signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) throw Error('Public contact lookup returned HTTP ' + response.status)
    const bytes = Buffer.from(await response.arrayBuffer())
    assert(bytes.length > 0 && bytes.length <= 2 * 1024 * 1024, 'Invalid contact record size')
    return bytes.toString('base64')
  }
  const [registry, profile] = await Promise.all([
    getRecord(ports.registryPort ?? process.env.FINNEY_REGISTRY_PORT ?? network.registryPort, '/keys/'),
    getRecord(ports.relayPort ?? process.env.FINNEY_RELAY_PORT ?? network.relayPort, '/profiles/'),
  ])
  const data = Buffer.from(JSON.stringify({ format: 'finney-public-contact-v1', address, registry, profile }))
  const digest = createHash('sha256').update(data).digest('hex')
  return publishOnce(path.join(directory, digest + '.finney-contact.json'), data)
}

if (require.main === module) {
  const [directory, address] = process.argv.slice(2)
  exportPublicContact(directory, address).then(file => console.log(file)).catch(error => {
    console.error(error.message)
    process.exitCode = 1
  })
}
module.exports = { exportPublicContact }
