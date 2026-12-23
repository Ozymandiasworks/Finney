'use strict'

// Read-only host observation for a testnet wallet preparing an offline review.
// A saved observation is a point-in-time record. Recheck selected outpoints at
// the host before submitting a reviewed transaction.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const { Address, Script } = require('bitcore-lib-xec')
const { reviewFunding, maxSnapshotBytes } = require('../src/utils/testnet-funding')
const { ChronikClient } = require('chronik-client')
const { chronikUrl } = require('../src/utils/network-services')(true)

async function readFunding(address, client = new ChronikClient([chronikUrl])) {
  assert(typeof address === 'string' && address.startsWith('ectest:'))
  const owner = new Address(address)
  assert(owner.toCashAddress() === address && owner.isPayToPublicKeyHash())
  const script = Script.buildPublicKeyHashOut(owner).toHex()
  const genesis = await client.block(0)
  assert.equal(genesis.blockInfo.hash, '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943')
  const tip = await client.blockchainInfo()
  const page = await client.address(address).utxos()
  assert.equal(page.outputScript, script)
  const eligible = page.utxos.filter(c => c.blockHeight > 0 && !c.isCoinbase && !c.token && !Object.keys(c.plugins || {}).length)
  assert(eligible.length <= 256, 'Too many outputs for a single offline review')
  const outputs = []
  let rawCharacters = 0
  for (const coin of eligible) {
    const { txid, outIdx } = coin.outpoint
    assert.match(txid, /^[0-9a-f]{64}$/)
    assert(Number.isSafeInteger(outIdx) && outIdx >= 0 && coin.blockHeight <= tip.tipHeight)
    const previous = await client.tx(txid)
    assert.equal(previous.txid, txid)
    assert.equal(previous.block?.height, coin.blockHeight)
    const output = previous.outputs[outIdx]
    assert(output && !output.spentBy && !output.token && !Object.keys(output.plugins || {}).length)
    assert.equal(output.outputScript, script)
    assert.equal(output.sats, coin.sats)
    const { rawTx } = await client.rawTx(txid)
    assert(typeof rawTx === 'string' && rawTx.length <= 2 * 1024 * 1024)
    rawCharacters += rawTx.length
    assert(rawCharacters < maxSnapshotBytes, 'Funding snapshot exceeds the offline review limit')
    outputs.push({ txid, outIdx, sats: coin.sats.toString(), blockHeight: coin.blockHeight, rawTx })
  }
  const latest = await client.blockchainInfo()
  assert.equal(latest.tipHash, tip.tipHash, 'Tip changed during funding read. Read again.')
  const snapshot = { format: 'finney-testnet-funding-v1', observedAt: new Date().toISOString(), address, outputScript: script,
    tipHeight: tip.tipHeight, tipHash: tip.tipHash, outputs }
  assert(Buffer.byteLength(JSON.stringify(snapshot)) + 1 <= maxSnapshotBytes)
  reviewFunding(snapshot, address)
  return snapshot
}

if (require.main === module) {
  const [address, file] = process.argv.slice(2)
  readFunding(address).then(async result => {
    await fs.writeFile(file, JSON.stringify(result) + '\n', { flag: 'wx' })
    console.log(JSON.stringify({ address, tipHeight: result.tipHeight, eligibleOutputs: result.outputs.length,
      confirmedOrdinarySats: result.outputs.reduce((sum, o) => sum + BigInt(o.sats), 0n).toString() }))
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
}
module.exports = { readFunding }
