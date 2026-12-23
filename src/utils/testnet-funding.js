/* eslint-env node, es2020 */
// This module is shared with the CommonJS host observation tool.
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { Address, Script, Transaction, crypto } = require('bitcore-lib-xec')

const maxSnapshotBytes = 8 * 1024 * 1024
const hashPattern = /^[0-9a-f]{64}$/

function pairedFeeAuthorization(txid, feeSats, envelope) {
  return crypto.Hash.sha256(
    Buffer.from(
      JSON.stringify([
        'finney-testnet-paired-fee-review-v2',
        txid,
        feeSats,
        crypto.Hash.sha256(envelope).toString('hex'),
      ]),
      'utf8',
    ),
  )
}

function formatTestXec(sats) {
  return (
    (sats / 100n).toString() + '.' + (sats % 100n).toString().padStart(2, '0')
  )
}

// Verifies what the original transactions paid. Unspent status and block
// metadata are observations from the host and require a fresh online check.
function reviewFunding(snapshot, expectedAddress) {
  if (
    snapshot?.format !== 'finney-testnet-funding-v1' ||
    typeof expectedAddress !== 'string' ||
    !expectedAddress.startsWith('ectest:') ||
    snapshot.address !== expectedAddress
  )
    throw Error('Wrong funding address or format')
  const owner = new Address(expectedAddress)
  const script = Script.buildPublicKeyHashOut(owner).toHex()
  if (
    !owner.isPayToPublicKeyHash() ||
    owner.toCashAddress() !== expectedAddress ||
    snapshot.outputScript !== script
  )
    throw Error('Wrong receiving script')
  if (
    !Number.isSafeInteger(snapshot.tipHeight) ||
    snapshot.tipHeight < 1 ||
    typeof snapshot.tipHash !== 'string' ||
    !hashPattern.test(snapshot.tipHash) ||
    typeof snapshot.observedAt !== 'string' ||
    !Number.isFinite(Date.parse(snapshot.observedAt)) ||
    new Date(snapshot.observedAt).toISOString() !== snapshot.observedAt ||
    !Array.isArray(snapshot.outputs) ||
    snapshot.outputs.length > 256
  )
    throw Error('Invalid snapshot')
  const seen = new Set()
  let total = 0n
  for (const coin of snapshot.outputs) {
    if (
      !coin ||
      typeof coin.txid !== 'string' ||
      !hashPattern.test(coin.txid) ||
      !Number.isSafeInteger(coin.outIdx) ||
      coin.outIdx < 0 ||
      !Number.isSafeInteger(coin.blockHeight) ||
      coin.blockHeight < 1 ||
      coin.blockHeight > snapshot.tipHeight ||
      typeof coin.sats !== 'string' ||
      !/^[1-9][0-9]{0,15}$/.test(coin.sats) ||
      typeof coin.rawTx !== 'string' ||
      coin.rawTx.length > 2 * 1024 * 1024 ||
      coin.rawTx.length % 2 ||
      !/^[0-9a-f]+$/.test(coin.rawTx)
    )
      throw Error('Invalid funding output')
    const key = coin.txid + ':' + coin.outIdx
    if (seen.has(key)) throw Error('Duplicate funding output')
    seen.add(key)
    const tx = new Transaction(coin.rawTx)
    const output = tx.outputs[coin.outIdx]
    if (
      tx.txid !== coin.txid ||
      tx.toBuffer().toString('hex') !== coin.rawTx ||
      !output ||
      output.script.toHex() !== script ||
      !Number.isSafeInteger(output.satoshis) ||
      BigInt(output.satoshis) !== BigInt(coin.sats)
    )
      throw Error('Funding transaction mismatch')
    total += BigInt(coin.sats)
  }
  return {
    address: expectedAddress,
    tipHeight: snapshot.tipHeight,
    observedAt: snapshot.observedAt,
    count: seen.size,
    testXec: formatTestXec(total),
  }
}

// A paired observation supplements the legacy receiving-address snapshot.
// It is display-only. Message history and these observations never add inputs
// to either the live wallet or the offline fee planner.
function inspectPairedBalance(record, owner, peer) {
  const fail = () => {
    throw Error('Invalid paired balance observation')
  }
  const fields = (value, keys) =>
    value && Object.keys(value).sort().join(',') === keys
  if (
    !fields(record, 'format,funding,peer,transfers') ||
    record?.format !== 'finney-testnet-paired-balance-v1' ||
    typeof peer !== 'string' ||
    !peer.startsWith('ectest:') ||
    peer === owner ||
    record.peer !== peer ||
    !Array.isArray(record.transfers) ||
    record.transfers.length > 256
  )
    fail()
  const funding = reviewFunding(record.funding, owner)
  if (
    !fields(
      record.funding,
      'address,format,observedAt,outputScript,outputs,tipHash,tipHeight',
    ) ||
    record.funding.outputs.some(
      coin => !fields(coin, 'blockHeight,outIdx,rawTx,sats,txid'),
    )
  )
    fail()
  const transactions = new Set()
  const outputs = []
  for (const item of record.transfers) {
    if (
      !fields(item, 'digest,direction,height,rawTx,stamp,unspent') ||
      typeof item.rawTx !== 'string' ||
      item.rawTx.length > 2 * 1024 * 1024 ||
      item.rawTx.length % 2 ||
      !/^[0-9a-f]+$/.test(item.rawTx) ||
      typeof item.digest !== 'string' ||
      !hashPattern.test(item.digest) ||
      !['incoming', 'outgoing'].includes(item.direction) ||
      !Number.isSafeInteger(item.height) ||
      item.height < 1 ||
      item.height > funding.tipHeight ||
      !Array.isArray(item.stamp) ||
      !item.stamp.length ||
      item.stamp.length > 256 ||
      !Array.isArray(item.unspent) ||
      item.unspent.length > 256
    )
      fail()
    const tx = new Transaction(item.rawTx)
    if (
      tx.toBuffer().toString('hex') !== item.rawTx ||
      transactions.has(tx.txid) ||
      tx.outputs.length > 256
    )
      fail()
    transactions.add(tx.txid)
    const indices = xs =>
      new Set(
        xs.filter(
          i => Number.isSafeInteger(i) && i >= 0 && i < tx.outputs.length,
        ),
      )
    const stamp = indices(item.stamp)
    const unspent = indices(item.unspent)
    if (
      stamp.size !== item.stamp.length ||
      unspent.size !== item.unspent.length ||
      item.stamp.reduce((sum, i) => sum + tx.outputs[i].satoshis, 0) !== 546
    )
      fail()
    for (const [index, output] of tx.outputs.entries()) {
      const relevant =
        item.direction === 'incoming' ? stamp.has(index) : !stamp.has(index)
      if (!relevant || !output.script.isPublicKeyHashOut()) {
        if (unspent.has(index) || (relevant && stamp.has(index))) fail()
        continue
      }
      if (!Number.isSafeInteger(output.satoshis) || output.satoshis <= 0) fail()
      outputs.push({
        txid: tx.txid,
        index,
        sats: output.satoshis,
        address: output.script.toAddress('testnet').toCashAddress(),
        digest: item.digest,
        kind: item.direction === 'incoming' ? 'stamp' : 'change',
        unspent: unspent.has(index),
      })
    }
  }
  return { funding, outputs }
}

module.exports = {
  pairedFeeAuthorization,
  reviewFunding,
  inspectPairedBalance,
  maxSnapshotBytes,
  formatTestXec,
}
