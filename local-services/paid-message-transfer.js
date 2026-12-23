'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { PublicKey, Script, Transaction, crypto: { BN, Signature, ECDSA } } = require('bitcore-lib-xec')
const { MessageSet } = require('../src/cashweb/relay/relay_pb')
const maxEnvelopeBytes = 8 * 1024 * 1024 // Local relay request limit.

function transferPath(directory, txid, suffix) {
  assert.match(txid, /^[0-9a-f]{64}$/)
  return path.join(directory, txid + suffix)
}

async function publishOnce(target, bytes) {
  const pending = path.join(path.dirname(target), randomUUID() + '.pending')
  const handle = await fs.open(pending, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Link a complete file into the local NTFS queue without replacing it.
    try { await fs.link(pending, target) }
    catch (error) {
      if (error.code !== 'EEXIST') throw error
      assert((await fs.readFile(target)).equals(bytes), 'Conflicting transfer already exists')
    }
  } finally {
    await fs.unlink(pending)
  }
  return target
}

async function readBounded(target, limit) {
  const file = await fs.open(target, 'r')
  try {
    const stat = await file.stat()
    assert(stat.isFile() && stat.size > 0 && stat.size <= limit, 'Invalid transfer file size')
    const bytes = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < bytes.length) {
      const read = await file.read(bytes, offset, bytes.length - offset, offset)
      assert(read.bytesRead > 0, 'Incomplete transfer file')
      offset += read.bytesRead
    }
    assert.equal((await file.stat()).size, bytes.length, 'Transfer file changed during read')
    return bytes
  } finally {
    await file.close()
  }
}

function publishCandidate(directory, expected, envelope) {
  readEnvelope(envelope, expected)
  return publishOnce(transferPath(directory, expected.txid, '.finney-envelope.bin'), Buffer.from(envelope))
}

function loadCandidate(directory, txid) {
  return readBounded(transferPath(directory, txid, '.finney-envelope.bin'), maxEnvelopeBytes)
}

function publishTransfer(directory, transfer) {
  assert(transfer.envelope.length > 0 && transfer.envelope.length <= maxEnvelopeBytes)
  const record = JSON.stringify({ receipt: transfer.receipt, envelope: Buffer.from(transfer.envelope).toString('base64') })
  return publishOnce(transferPath(directory, transfer.receipt.txid, '.finney-message.json'), Buffer.from(record))
}

async function loadTransfer(directory, txid) {
  const record = await readBounded(transferPath(directory, txid, '.finney-message.json'),
    4 * Math.ceil(maxEnvelopeBytes / 3) + 2048)
  const { receipt, envelope } = JSON.parse(record.toString('utf8'))
  assert.equal(receipt.txid, txid, 'Transfer file contains another payment')
  assert.equal(typeof envelope, 'string')
  const bytes = Buffer.from(envelope, 'base64')
  assert(bytes.toString('base64') === envelope, 'Invalid transfer encoding')
  return { envelope: bytes, receipt }
}

function checkLocalRelay(relay) {
  const url = new URL(relay.url)
  assert(url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.origin === relay.url.replace(/\/$/, ''),
    'Expected a local Finney relay')
}

// These records are exchanged over a trusted host-to-guest transport. The host
// checks the chain; an offline recipient can only check the envelope against
// that observation and its own expected correspondent and payment.
function checkEnvelope(message, expected) {
  const address = key => PublicKey.fromBuffer(Buffer.from(key)).toAddress('testnet').toCashAddress()
  assert.equal(address(message.getSourcePublicKey_asU8()), expected.sender, 'Unexpected sender')
  assert.equal(address(message.getDestinationPublicKey_asU8()), expected.recipient, 'Unexpected recipient')
  assert.equal(message.getScheme(), 1, 'Expected an encrypted Finney message')
  assert(message.getPayload_asU8().length > 0, 'Missing encrypted payload')
  const parts = message.getStamp()?.getStampOutpointsList()
  assert.equal(parts?.length, 1, 'Expected one stamp transaction')
  const bytes = Buffer.from(parts[0].getStampTx_asU8())
  const tx = new Transaction(bytes)
  assert.equal(tx.txid, expected.txid, 'Unexpected stamp transaction')
  const indexes = parts[0].getVoutsList()
  assert(indexes.length && new Set(indexes).size === indexes.length, 'Invalid stamp output list')
  let sats = 0
  for (const index of indexes) {
    assert(Number.isSafeInteger(index) && index >= 0 && index < tx.outputs.length, 'Missing stamp output')
    sats += tx.outputs[index].satoshis
  }
  assert.equal(sats, 546, 'Expected 5.46 test XEC')
  return bytes
}

async function collectEnvelope(relay, expected) {
  checkLocalRelay(relay)
  const page = await relay.getMessages(expected.recipient, 0)
  const matches = page.getMessagesList().filter(message => {
    const parts = message.getStamp()?.getStampOutpointsList() || []
    return parts.some(part => new Transaction(Buffer.from(part.getStampTx_asU8())).txid === expected.txid)
  })
  assert.equal(matches.length, 1, 'Expected one message for the reviewed payment')
  const [message] = matches
  checkEnvelope(message, expected)
  const set = new MessageSet()
  set.addMessages(message)
  return Buffer.from(set.serializeBinary())
}

function readEnvelope(envelope, expected) {
  assert(envelope.length > 0 && envelope.length <= maxEnvelopeBytes, 'Invalid message set size')
  const set = MessageSet.deserializeBinary(envelope)
  const messages = set.getMessagesList()
  assert.equal(messages.length, 1, 'Expected one encrypted message')
  return { set, bytes: checkEnvelope(messages[0], expected) }
}

// A quote reads the inputs currently available to spend. Reading it never
// submits the signed bytes or publishes the message to the recipient.
async function reviewTransferFee(chain, relay, expected, envelope, inputOwner, readPairInputs) {
  checkLocalRelay(relay)
  const { set, bytes } = readEnvelope(envelope, expected)
  await relay.validateMessages(expected.recipient, set)
  const tx = new Transaction(bytes)
  const tip = readPairInputs ? await chain.blockchainInfo() : null
  const seen = new Set()
  const pages = new Map()
  let pairInputs
  let total = 0n
  assert(tx.inputs.length > 0, 'Missing payment inputs')
  for (const [inputIndex, input] of tx.inputs.entries()) {
    const id = input.prevTxId.toString('hex')
    const index = input.outputIndex
    const outpoint = id + ':' + index
    assert(!seen.has(outpoint), 'Repeated payment input')
    seen.add(outpoint)
    const previous = await chain.tx(id)
    assert.equal(previous.txid, id)
    const output = previous.outputs[index]
    assert(output && !previous.isCoinbase && !output.spentBy && !output.token &&
      !Object.keys(output.plugins || {}).length, 'Unavailable payment input')
    assert(typeof output.sats === 'bigint' && output.sats > 0n)
    const script = Script.fromHex(output.outputScript)
    assert(script.isPublicKeyHashOut(), 'Expected ordinary wallet funding')
    const address = script.toAddress('testnet').toCashAddress()
    if (inputOwner && address !== inputOwner) {
      assert(readPairInputs, 'Payment input belongs to a different wallet')
      pairInputs ??= await readPairInputs()
      const owned = pairInputs.get(outpoint)
      assert(owned && owned.address === address && BigInt(owned.sats) === output.sats,
        'Payment input is outside confirmed paired wallet funding')
    }
    assert(new Script.Interpreter().verify(input.script, script, tx, inputIndex,
      Script.Interpreter.SCRIPT_ENABLE_SIGHASH_FORKID, new BN(output.sats.toString())), 'Invalid payment signature')
    if (!pages.has(address)) pages.set(address, await chain.address(address).utxos())
    const page = pages.get(address)
    assert.equal(page.outputScript, output.outputScript)
    const matches = page.utxos.filter(row => row.outpoint.txid === id && row.outpoint.outIdx === index)
    assert.equal(matches.length, 1, 'Payment input is unavailable')
    const [coin] = matches
    assert(Number.isSafeInteger(coin.blockHeight) && coin.blockHeight > 0 &&
      !coin.isCoinbase && !coin.token && !Object.keys(coin.plugins || {}).length, 'Expected confirmed ordinary funding')
    assert.equal(coin.sats, output.sats, 'Previous output value differs from current funding')
    total += output.sats
  }
  for (const output of tx.outputs) {
    assert(Number.isSafeInteger(output.satoshis) && output.satoshis >= 0)
    total -= BigInt(output.satoshis)
  }
  assert(total >= 0n && total <= BigInt(Number.MAX_SAFE_INTEGER), 'Invalid transaction fee')
  if (tip) {
    const end = await chain.blockchainInfo()
    assert(end.tipHash === tip.tipHash && end.tipHeight === tip.tipHeight, 'Tip changed during paired fee review')
  }
  return { txid: tx.txid, sender: expected.sender, recipient: expected.recipient,
    stampSats: 546, feeSats: Number(total), inputs: tx.inputs.length, outputs: tx.outputs.length }
}

async function confirmTransfer(chain, expected, envelope) {
  const { bytes } = readEnvelope(envelope, expected)
  const tx = await chain.tx(expected.txid)
  assert.equal(tx.txid, expected.txid)
  assert(Number.isSafeInteger(tx.block?.height) && tx.block.height > 0, 'Payment awaiting confirmation')
  assert.equal((await chain.rawTx(expected.txid)).rawTx, bytes.toString('hex'), 'Confirmed payment bytes differ')
  return { envelope, receipt: {
    network: 'ectest', sender: expected.sender, recipient: expected.recipient,
    txid: expected.txid, height: tx.block.height,
  } }
}

// A delivery code presents an existing payment for lookup. Its contents never
// authorize broadcasting the embedded transaction.
async function confirmDeliveryCode(chain, expected, text) {
  assert(typeof text === 'string' && text.length <= 2000, 'Invalid delivery code size')
  const code = JSON.parse(text)
  assert.deepEqual(Object.keys(code).sort(), ['envelope', 'format', 'txid'])
  assert.equal(code.format, 'finney-paid-message-v1')
  assert.equal(code.txid, expected.txid, 'Unexpected delivery code payment')
  assert.equal(typeof code.envelope, 'string')
  const bytes = Buffer.from(code.envelope, 'base64')
  assert.equal(bytes.toString('base64'), code.envelope, 'Invalid envelope encoding')
  return confirmTransfer(chain, expected, bytes)
}

function readOfflineReview(expected, text) {
  assert(typeof text === 'string' && text.length <= 2000, 'Invalid review code size')
  const code = JSON.parse(text)
  const paired = code.format === 'finney-offline-fee-review-v2'
  assert.deepEqual(Object.keys(code).sort(), paired ? ['envelope', 'feeSats', 'format', 'ownerSig', 'txid'] : ['envelope', 'feeSats', 'format', 'txid'])
  assert(paired || code.format === 'finney-offline-fee-review-v1')
  assert.equal(code.txid, expected.txid, 'Different transaction from the wallet review')
  assert(Number.isSafeInteger(code.feeSats) && code.feeSats >= 0)
  assert(typeof code.envelope === 'string')
  const envelope = Buffer.from(code.envelope, 'base64')
  assert.equal(envelope.toString('base64'), code.envelope, 'Invalid review envelope encoding')
  const { set, bytes } = readEnvelope(envelope, expected)
  if (paired) {
    const { pairedFeeAuthorization } = require('../src/utils/testnet-funding')
    assert(typeof code.ownerSig === 'string' && /^[a-f0-9]{16,144}$/.test(code.ownerSig))
    const der = Buffer.from(code.ownerSig, 'hex')
    const signature = Signature.fromDER(der)
    assert.equal(signature.toDER().toString('hex'), code.ownerSig)
    const key = PublicKey.fromBuffer(Buffer.from(set.getMessagesList()[0].getSourcePublicKey_asU8()))
    assert.equal(key.toAddress('testnet').toCashAddress(), expected.sender)
    assert(ECDSA.verify(pairedFeeAuthorization(expected.txid, code.feeSats, envelope), signature, key),
      'Invalid paired fee authorization')
  }
  return { envelope, bytes, feeSats: code.feeSats, paired }
}

async function reviewOfflineCode(chain, relay, expected, text, readPairInputs) {
  const { envelope, feeSats, paired } = readOfflineReview(expected, text)
  const quote = await reviewTransferFee(chain, relay, expected, envelope, expected.sender, paired ? readPairInputs : undefined)
  assert.equal(quote.feeSats, feeSats, 'Host fee differs from the wallet review')
  return { envelope, quote }
}

function readConfirmedEnvelope(expected, envelope, receipt) {
  assert.equal(receipt.network, 'ectest')
  assert.equal(receipt.sender, expected.sender)
  assert.equal(receipt.recipient, expected.recipient)
  assert.equal(receipt.txid, expected.txid)
  assert(Number.isSafeInteger(receipt.height) && receipt.height > 0, 'Missing host confirmation')
  return readEnvelope(envelope, expected).set
}

async function receiveTransfer(relay, expected, envelope, receipt) {
  checkLocalRelay(relay)
  const set = readConfirmedEnvelope(expected, envelope, receipt)
  // The local relay also verifies the recipient commitment before storing.
  await relay.validateMessages(expected.recipient, set)
  await relay.pushMessages(expected.recipient, set)
}

module.exports = { collectEnvelope, publishCandidate, loadCandidate, readEnvelope, reviewTransferFee, readOfflineReview, reviewOfflineCode, confirmTransfer, confirmDeliveryCode, publishTransfer, loadTransfer, readConfirmedEnvelope, receiveTransfer, publishOnce, readBounded }
