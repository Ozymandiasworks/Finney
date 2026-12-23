'use strict'

// Assemble public transfer data for an already-installed offline wallet.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const os = require('node:os')
const { execFile } = require('node:child_process')
const run = require('node:util').promisify(execFile)
const { collectEnvelope, loadCandidate, confirmTransfer, publishTransfer, readConfirmedEnvelope, readBounded } = require('./paid-message-transfer')
const { readFunding } = require('./read-testnet-funding')
const { readEnvelope } = require('./paid-message-transfer')
const { inspectPairedBalance, maxSnapshotBytes } = require('../src/utils/testnet-funding')
const { Transaction } = require('bitcore-lib-xec')

async function observePairedBalance(chain, guest, host, funding, transfers) {
  const record = { format: 'finney-testnet-paired-balance-v1', peer: host, funding, transfers: [] }
  const pages = new Map()
  const spendingTransactions = new Map()
  const seen = new Set()
  assert(transfers.length <= 256)
  let bytesUsed = Buffer.byteLength(JSON.stringify(funding))
  for (const { receipt, envelope } of transfers) {
    const incoming = receipt.recipient === guest
    assert.equal(receipt.sender, incoming ? host : guest)
    assert.equal(receipt.recipient, incoming ? guest : host)
    assert(!seen.has(receipt.txid) && receipt.height <= funding.tipHeight)
    seen.add(receipt.txid)
    const { set, bytes } = readEnvelope(envelope, receipt)
    bytesUsed += 2 * bytes.length
    assert(bytesUsed < maxSnapshotBytes, 'Paired balance exceeds review limit')
    const msg = set.getMessagesList()[0]
    const stamp = msg.getStamp().getStampOutpointsList()[0].getVoutsList()
    const tx = new Transaction(bytes)
    const previous = await chain.tx(tx.txid)
    assert.equal(previous.txid, tx.txid)
    assert.equal(previous.block?.height, receipt.height)
    assert.equal(previous.outputs.length, tx.outputs.length)
    assert(!previous.isCoinbase)
    const unspent = []
    for (const [i, out] of tx.outputs.entries()) {
      if (incoming !== stamp.includes(i) || !out.script.isPublicKeyHashOut()) continue
      const address = out.script.toAddress('testnet').toCashAddress()
      if (!pages.has(address)) pages.set(address, await chain.address(address).utxos())
      const page = pages.get(address)
      const output = previous.outputs[i]
      assert.equal(page.outputScript, out.script.toHex())
      assert.equal(output.outputScript, page.outputScript)
      assert.equal(output.sats, BigInt(out.satoshis))
      assert(!output.token && !Object.keys(output.plugins || {}).length)
      const rows = page.utxos.filter(c => c.outpoint.txid === tx.txid && c.outpoint.outIdx === i)
      if (output.spentBy) {
        assert.equal(rows.length, 0, 'Conflicting spent output observation')
        const { txid, outIdx } = output.spentBy
        assert.match(txid, /^[a-f0-9]{64}$/)
        assert(Number.isSafeInteger(outIdx) && outIdx >= 0)
        if (!spendingTransactions.has(txid)) spendingTransactions.set(txid, await chain.tx(txid))
        const spender = spendingTransactions.get(txid)
        assert.equal(spender.txid, txid)
        assert.deepEqual(spender.inputs[outIdx]?.prevOut, { txid: tx.txid, outIdx: i },
          'Spending transaction refers to a different output')
        continue
      }
      assert.equal(rows.length, 1, 'Could not corroborate paired output status')
      const [coin] = rows
      assert.equal(coin.sats, output.sats)
      assert.equal(coin.blockHeight, receipt.height)
      assert(!coin.isCoinbase && !coin.token && !Object.keys(coin.plugins || {}).length)
      unspent.push(i)
    }
    record.transfers.push({ direction: incoming ? 'incoming' : 'outgoing', height: receipt.height,
      digest: createHash('sha256').update(msg.getPayload_asU8()).digest('hex'),
      rawTx: bytes.toString('hex'), stamp, unspent })
  }
  const tip = await chain.blockchainInfo()
  assert(tip.tipHeight === funding.tipHeight && tip.tipHash === funding.tipHash, 'Tip changed during paired observation')
  assert(Buffer.byteLength(JSON.stringify(record)) + 1 <= maxSnapshotBytes)
  inspectPairedBalance(record, guest, host)
  return record
}

async function writePairedDisc({ iso, host, guest, card, transfers, funding, balance }, writer = path.join(__dirname, 'make-iso.ps1')) {
  assert(process.platform === 'win32' && path.isAbsolute(iso) && path.extname(iso).toLowerCase() === '.iso')
  assert.match(host, /^ectest:[a-z0-9]{42}$/)
  assert.match(guest, /^ectest:[a-z0-9]{42}$/)
  assert.notEqual(host, guest)
  // Preserve the exact card selected at pairing, including its filename.
  const contactName = path.basename(card)
  const contactBytes = await readBounded(card, 6 * 1024 * 1024)
  assert.equal(contactName, createHash('sha256').update(contactBytes).digest('hex') + '.finney-contact.json')
  const contact = JSON.parse(contactBytes)
  assert.equal(contact.format, 'finney-public-contact-v1')
  assert.equal(contact.address, host)
  assert.deepEqual(Object.keys(contact).sort(), ['address', 'format', 'profile', 'registry'])
  // IMAPI and Windows PowerShell need short working paths even when the
  // wallet profile is several directories deep or on a different drive.
  const parent = await fs.realpath(os.tmpdir())
  const scratch = await fs.mkdtemp(path.join(parent, 'finney-iso-'))
  try {
    const data = path.join(scratch, 'data')
    await fs.mkdir(data)
    await fs.writeFile(path.join(data, contactName), contactBytes, { flag: 'wx' })
    const messages = []
    for (const transfer of transfers) messages.push(path.basename(await publishTransfer(data, transfer)))
    const fundingName = guest.slice('ectest:'.length) + '.finney-funding.json'
    await fs.writeFile(path.join(data, fundingName), JSON.stringify(funding) + '\n', { flag: 'wx' })
    const balanceName = guest.slice(7) + '.finney-balance.json'
    if (balance) {
      inspectPairedBalance(balance, guest, host)
      assert.deepEqual(balance.funding, funding)
      await fs.writeFile(path.join(data, balanceName), JSON.stringify(balance) + '\n', { flag: 'wx' })
    }
    const files = (await fs.readdir(data)).sort()
    assert.deepEqual(files, [contactName, ...messages, fundingName, ...(balance ? [balanceName] : [])].sort())
    const staged = path.join(scratch, 'paired.iso')
    await run('powershell.exe', ['-NoProfile', '-File', writer,
      '-Stage', data, '-Iso', staged, '-VolumeName', 'FINNEY_PAIRED', '-Udf'], { windowsHide: true })
    // A link on the destination volume makes the completed copy visible
    // atomically and never replaces an image already open in VirtualBox.
    const target = path.toNamespacedPath(iso)
    const pending = path.join(path.dirname(target), randomUUID() + '.tmp')
    await fs.copyFile(staged, pending, fs.constants.COPYFILE_EXCL)
    try { await fs.link(pending, target) } finally { await fs.unlink(pending) }
    const guestFundingSats = funding.outputs.reduce((sum, out) => sum + BigInt(out.sats), 0n).toString()
    return { iso, files, fundingHeight: funding.tipHeight, guestFundingSats }
  } finally {
    const cleanup = await fs.realpath(scratch)
    assert.equal(cleanup, scratch)
    assert.equal(path.dirname(cleanup), parent)
    await fs.rm(cleanup, { recursive: true, force: true })
  }
}

async function preparePairedDisc({ iso, host, guest, txid, card, replyDirectory, outboxDirectory }, chain, relay, writer) {
  assert.match(txid, /^[a-f0-9]{64}$/)
  if (replyDirectory !== undefined) assert(path.isAbsolute(replyDirectory))
  if (outboxDirectory !== undefined) assert(path.isAbsolute(outboxDirectory) && replyDirectory === undefined)
  const expected = replyDirectory === undefined ? { sender: host, recipient: guest, txid } : { sender: guest, recipient: host, txid }
  const queue = replyDirectory ?? outboxDirectory
  const envelope = queue === undefined ? await collectEnvelope(relay, expected) : await loadCandidate(queue, txid)
  const transfer = await confirmTransfer(chain, expected, envelope)
  await relay.validateMessages(expected.recipient, readConfirmedEnvelope(expected, envelope, transfer.receipt))
  const funding = await readFunding(guest, chain)
  const balance = await observePairedBalance(chain, guest, host, funding, [transfer])
  const media = await writePairedDisc({ iso, host, guest, card, transfers: [transfer], funding, balance }, writer)
  return { ...media, txid, confirmedHeight: transfer.receipt.height }
}

async function preparePairedOutbox({ directory, outboxDirectory, host, guest, card }, chain, relay, writer) {
  const root = await fs.realpath(directory)
  const entries = await fs.readdir(outboxDirectory, { withFileTypes: true })
  const candidates = entries.filter(entry => entry.isFile() && /^[0-9a-f]{64}\.finney-envelope\.bin$/.test(entry.name))
  const prepared = [], pending = [], existing = []
  for (const entry of candidates.sort((a, b) => a.name.localeCompare(b.name))) {
    const txid = entry.name.slice(0, 64)
    const iso = path.join(root, txid + '.iso')
    try {
      // Never offer an existing image as a newly verified transfer.
      await fs.lstat(iso)
      existing.push(txid)
      continue
    } catch (error) { if (error.code !== 'ENOENT') throw error }
    try {
      prepared.push(await preparePairedDisc({ iso, host, guest, txid, card, outboxDirectory }, chain, relay, writer))
    } catch (error) {
      if (error.message === 'Payment awaiting confirmation') pending.push(txid)
      else if (error.code === 'EEXIST' && await fs.lstat(iso).catch(() => null)) existing.push(txid)
      else throw error
    }
  }
  return { prepared, pending, existing }
}

module.exports = { preparePairedDisc, preparePairedOutbox, writePairedDisc, observePairedBalance }
