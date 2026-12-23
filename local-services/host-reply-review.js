'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createHash } = require('node:crypto')
const vmDrive = require('./offline-vm-drive')
const { ChronikClient } = require('chronik-client')
const { localTransferRelay, displayPaymentQuote } = require('./transfer-message')
const { readBounded, readEnvelope, readOfflineReview, reviewOfflineCode, publishCandidate, publishOnce, loadCandidate,
  confirmTransfer, readConfirmedEnvelope } = require('./paid-message-transfer')
const { writePairedDisc, observePairedBalance } = require('./prepare-paired-disc')
const { readFunding } = require('./read-testnet-funding')
const { exportPublicContact } = require('./export-public-contact')
const { settleReply } = require('./settle-reply')
const { transactionSeen, SubmissionUnknown } = require('./paid-submission.cjs')
const { chronikUrl } = require('../src/utils/network-services')(true)

// Route both reads and the single signed transaction through the wallet session.
function walletChain(request) {
  const client = new ChronikClient([chronikUrl])
  const fetchRoute = (url, options) => request(url, { ...options, redirect: 'error', cache: 'no-store',
    credentials: 'omit', signal: AbortSignal.timeout(20000) })
  async function protobuf(route, options) {
    const response = await fetchRoute(chronikUrl + route, options)
    if (!response.ok) throw Error('Testnet request failed')
    return new Uint8Array(await response.arrayBuffer())
  }
  client.proxyInterface().get = route => {
    assert(/^\/(?:block\/0|blockchain-info|(?:raw-tx|tx)\/[a-f0-9]{64}|script\/p2pkh\/[a-f0-9]{40}\/utxos)$/.test(route))
    return protobuf(route)
  }
  client.proxyInterface().post = (route, body) => {
    assert.equal(route, '/broadcast-tx')
    return protobuf(route, { method: 'POST', body, headers: { 'Content-Type': 'application/x-protobuf' } })
  }
  return { block: height => client.block(height), blockchainInfo: () => client.blockchainInfo(),
    tx: id => client.tx(id), address: address => client.address(address),
    rawTx: id => client.rawTx(id), broadcastTx: raw => client.broadcastTx(raw),
    seen: (id, hex) => transactionSeen(client, chronikUrl, id, hex, fetchRoute) }
}

async function confirmedPairTransfers({ profile, settings, chain, relay }, host, guest, ids) {
  assert(ids.length <= 256, 'Too many paired transfers for one offline observation')
  const transfers = []
  for (const txid of ids) {
    const reply = await fs.stat(path.join(settings.FINNEY_PAIRED_CONFIRMED_INBOX, txid + '.finney-message.json'))
      .catch(error => { if (error.code !== 'ENOENT') throw error })
    const source = reply ? reviewedDirectory(profile, settings) : path.join(profile, 'paired-outbox')
    const expected = reply ? { sender: guest, recipient: host, txid } : { sender: host, recipient: guest, txid }
    const envelope = await loadCandidate(source, txid)
    const transfer = await confirmTransfer(chain, expected, envelope)
    await relay.validateMessages(expected.recipient, readConfirmedEnvelope(expected, envelope, transfer.receipt))
    transfers.push(transfer)
  }
  return transfers
}

async function writeWalletObservation(context, { iso, host, guest, card, ids, funding }, writer) {
  const transfers = await confirmedPairTransfers(context, host, guest, ids)
  const snapshot = funding || await readFunding(guest, context.chain)
  const balance = await observePairedBalance(context.chain, guest, host, snapshot, transfers)
  return { media: await writePairedDisc({ iso, host, guest, card, transfers, funding: snapshot, balance }, writer), transfers }
}

async function deliverToConnectedVm(context) {
  const { profile, settings, chain, relay } = context
  const state = await vmDrive.read(profile)
  if (!state) return
  const { owner: host, guest } = state
  await checkPair(settings, host, guest)
  assert.equal(path.basename(settings.FINNEY_PAIRED_CONTACT_FILE), state.card)
  const directory = context.deliveryDirectory || path.join(profile, 'vm-deliveries', path.basename(state.card, '.finney-contact.json'))
  await fs.mkdir(directory, { recursive: true })
  const ids = (await fs.readdir(directory)).filter(name => /^[0-9a-f]{64}\.iso$/.test(name)).map(name => name.slice(0, 64)).sort()
  const relayPort = Number(new URL(relay.url).port)
  const card = context.exportCard ? await context.exportCard() : await exportPublicContact(directory, host, { relayPort, registryPort: relayPort + 1 })
  const funding = await readFunding(guest, chain)
  const marker = JSON.stringify(['paired-balance-v1', path.basename(card), ids, funding.outputs.map(o => o.txid + ':' + o.outIdx).sort(), funding.tipHash])
  // Keep the previous deliveries available even if the guest missed a disc
  // change. Refresh funding and recheck the receipts at each new chain tip.
  const fingerprint = createHash('sha256').update(marker).digest('hex')
  return vmDrive.present(profile, state, fingerprint, iso =>
    writeWalletObservation(context, { iso, host, guest, card, ids, funding }))
}

async function pairedAddress(settings, owner) {
  assert(settings && settings.FINNEY_PAIRED_OFFLINE_HISTORY === '0' && settings.FINNEY_PAIRED_WALLET_ADDRESS === owner,
    'Reopen the wallet with its saved online host pairing.')
  const cardFile = settings.FINNEY_PAIRED_CONTACT_FILE
  const card = await readBounded(cardFile, 6 * 1024 * 1024)
  assert.equal(path.basename(cardFile), createHash('sha256').update(card).digest('hex') + '.finney-contact.json')
  return JSON.parse(card).address
}

async function checkPair(settings, owner, peer) {
  assert.equal(await pairedAddress(settings, owner), peer, 'Open the conversation with the paired offline wallet.')
}

async function manageVmDrive(context, select) {
  const { profile, settings, owner, peer } = context
  await checkPair(settings, owner, peer)
  const active = await vmDrive.read(profile)
  if (active) {
    if (await select('Stop delivery and restore the original disc?', ['Restore original disc'], active.name + ' · ' + active.original) !== 0) return null
    await vmDrive.restore(profile, active)
    return 'restored'
  }
  const machine = await vmDrive.chooseMachine(names => select('Choose the VM running the paired offline wallet.', names, peer))
  if (!machine) return null
  const drive = await selectVmDrive(machine, select)
  if (!drive) return null
  await vmDrive.connect(profile, machine, drive, settings, peer)
  await deliverToConnectedVm(context)
  return 'connected'
}

async function selectVmDrive(machine, select) {
  const slots = await vmDrive.inspect(machine.id)
  if (!slots.length) throw Error('No optical drive available.')
  const index = await select('Use this optical drive for automatic delivery?', slots.map(s => s.controller + ' ' + s.port + ':' + s.device),
    machine.name + '\n' + slots.map(s => s.controller + ' ' + s.port + ':' + s.device + ' · ' + s.medium).join('\n') +
    '\nFinney will update the disc with this contact’s encrypted messages, receipts and funding while the host wallet is open. Choose Offline VM delivery again to restore the original disc.')
  return slots[index] || null
}

function reviewedDirectory(profile, settings) {
  return path.join(profile, 'reviewed-replies', path.basename(settings.FINNEY_PAIRED_CONTACT_FILE, '.finney-contact.json'))
}

// Only the online host prepares delivery media. Preparing a disc never attaches
// it to a VM or submits a payment. Each image is immutable once published.
async function prepareWalletDeliveries(context, writer) {
  const { profile, settings, relay } = context
  const host = settings.FINNEY_PAIRED_WALLET_ADDRESS
  const guest = await pairedAddress(settings, host)
  const directory = context.deliveryDirectory || path.join(profile, 'vm-deliveries', path.basename(settings.FINNEY_PAIRED_CONTACT_FILE, '.finney-contact.json'))
  const outbox = path.join(profile, 'paired-outbox')
  const relayPort = Number(new URL(relay.url).port)
  let card
  const prepared = []
  const failures = []
  for (const reply of [false, true]) {
    const queue = reply ? settings.FINNEY_PAIRED_CONFIRMED_INBOX : outbox
    const files = await fs.readdir(queue, { withFileTypes: true }).catch(error => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    for (const entry of files) {
      const suffix = reply ? '.finney-message.json' : '.finney-envelope.bin'
      const txid = entry.name.slice(0, 64)
      if (!entry.isFile() || !/^[a-f0-9]{64}$/.test(txid) || entry.name !== txid + suffix) continue
      try {
        const iso = path.join(directory, txid + '.iso')
        const exists = await fs.lstat(iso).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (exists) continue
        const source = reply ? reviewedDirectory(profile, settings) : outbox
        const envelope = await loadCandidate(source, txid)
        const expected = reply ? { sender: guest, recipient: host, txid } : { sender: host, recipient: guest, txid }
        // A profile can retain messages from an earlier pairing.
        try { readEnvelope(envelope, expected) } catch (error) {
          if (error.code === 'ERR_ASSERTION' && ['Unexpected sender', 'Unexpected recipient'].includes(error.message)) continue
          throw error
        }
        await fs.mkdir(directory, { recursive: true })
        if (!card) card = context.exportCard ? await context.exportCard() : await exportPublicContact(directory, host, { relayPort, registryPort: relayPort + 1 })
        // Each newly prepared image can stand alone after a missed disc.
        const prior = (await fs.readdir(directory)).filter(name => /^[0-9a-f]{64}\.iso$/.test(name))
          .map(name => name.slice(0, 64)).filter(id => id !== txid).sort()
        const { media, transfers } = await writeWalletObservation(context, {
          iso, host, guest, card, ids: [...prior, txid],
        }, writer)
        prepared.push({ ...media, txid, confirmedHeight: transfers[transfers.length - 1].receipt.height })
      } catch (error) {
        if (error.message !== 'Payment awaiting confirmation') failures.push(error)
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, 'Could not prepare all queued VM deliveries')
  return prepared
}

async function currentPairInputs(context) {
  const { settings, profile, owner, peer, chain } = context
  await checkPair(settings, owner, peer)
  const directory = context.deliveryDirectory || path.join(profile, 'vm-deliveries', path.basename(settings.FINNEY_PAIRED_CONTACT_FILE, '.finney-contact.json'))
  const ids = (await fs.readdir(directory)).filter(name => /^[a-f0-9]{64}\.iso$/.test(name)).map(name => name.slice(0, 64)).sort()
  const transfers = await confirmedPairTransfers(context, owner, peer, ids)
  const funding = await readFunding(peer, chain)
  const record = await observePairedBalance(chain, peer, owner, funding, transfers)
  const { inspectPairedBalance } = require('../src/utils/testnet-funding')
  const { outputs } = inspectPairedBalance(record, peer, owner)
  return new Map(outputs.filter(coin => coin.unspent).map(coin => [coin.txid + ':' + coin.index, coin]))
}

async function reviewPairedReply(context) {
  const { settings, profile, owner, peer, text, chain, relay } = context
  await checkPair(settings, owner, peer)
  assert(typeof text === 'string' && text.length <= 2000, 'Unexpected reply code')
  const expected = { sender: peer, recipient: owner, txid: JSON.parse(text).txid }
  assert.match(expected.txid, /^[0-9a-f]{64}$/)
  readOfflineReview(expected, text)
  const genesis = await chain.block(0)
  assert.equal(genesis.blockInfo.hash, '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943')
  const { envelope, quote } = await reviewOfflineCode(chain, relay, expected, text, () => currentPairInputs(context))
  const directory = reviewedDirectory(profile, settings)
  await fs.mkdir(directory, { recursive: true })
  await publishCandidate(directory, expected, envelope)
  await publishOnce(path.join(directory, expected.txid + '.finney-fee-review.json'), Buffer.from(JSON.stringify(quote)))
  return displayPaymentQuote(quote)
}

async function readApproved(profile, settings, txid) {
  assert.match(txid, /^[0-9a-f]{64}$/)
  const directory = reviewedDirectory(profile, settings)
  const marker = path.join(directory, txid + '.awaiting-receipt.json')
  const quote = JSON.parse(await readBounded(marker, 2048))
  assert.equal(quote.txid, txid)
  await checkPair(settings, quote.recipient, quote.sender)
  const envelope = await loadCandidate(directory, txid)
  const text = JSON.stringify({ format: 'finney-offline-fee-review-v1', txid, feeSats: quote.feeSats, envelope: envelope.toString('base64') })
  return { marker, args: { directory, expected: { sender: quote.sender, recipient: quote.recipient, txid },
    approvedFeeSats: quote.feeSats, text } }
}

async function collectReplyReceipt({ profile, settings, chain, relay }, txid) {
  const { marker, args } = await readApproved(profile, settings, txid)
  const receipt = await settleReply('confirm', { ...args, inbox: settings.FINNEY_PAIRED_CONFIRMED_INBOX }, chain, relay)
  await fs.rm(marker, { force: true })
  return receipt
}

async function approvePairedReply(context, approve) {
  const { profile, settings, owner, peer, text, chain, relay } = context
  await checkPair(settings, owner, peer)
  const txid = JSON.parse(text).txid
  const expected = { sender: peer, recipient: owner, txid }
  assert.match(txid, /^[0-9a-f]{64}$/)
  const { envelope, bytes, feeSats } = readOfflineReview(expected, text)
  const directory = reviewedDirectory(profile, settings)
  // An earlier submission might have reached the network even if the host
  // lost its reply. In that case the signed inputs can no longer be quoted.
  const saved = await readBounded(path.join(directory, txid + '.finney-fee-review.json'), 2048)
    .catch(error => { if (error.code !== 'ENOENT') throw error })
  if (saved) assert.equal((await chain.block(0)).blockInfo.hash, '000000000933ea01ad0ee984209779baaec3ced90fa3f408719526f8d77f4943')
  if (saved && await chain.seen(txid, bytes.toString('hex'))) {
    assert((await loadCandidate(directory, txid)).equals(envelope))
    const quote = JSON.parse(saved)
    assert(quote.feeSats === feeSats && quote.sender === peer && quote.recipient === owner && quote.txid === txid)
    await publishOnce(path.join(directory, txid + '.awaiting-receipt.json'), saved)
    try {
      await collectReplyReceipt(context, txid)
      return { txid, state: 'confirmed' }
    } catch (error) {
      if (error.message !== 'Payment awaiting confirmation') throw error
      return { txid, state: 'submitted' }
    }
  }
  const quote = await reviewPairedReply(context)
  if (!await approve(quote)) return { txid, state: 'cancelled' }
  await checkPair(settings, owner, peer)
  const args = { directory, expected, approvedFeeSats: feeSats, text }
  const reviewed = await readBounded(path.join(directory, txid + '.finney-fee-review.json'), 2048)
  // Write the recovery record before the network call. Recovery only reads
  // confirmation state. Sending again requires a new explicit approval.
  await publishOnce(path.join(directory, txid + '.awaiting-receipt.json'), reviewed)
  try {
    await settleReply('submit', args, chain, relay, chain.seen, () => currentPairInputs(context))
  } catch (error) {
    if (error instanceof SubmissionUnknown) return { txid, state: 'submission-unknown' }
    throw error
  }
  return { txid, state: 'submitted' }
}

async function collectPendingReplies(context) {
  const directory = reviewedDirectory(context.profile, context.settings)
  let files
  try { files = await fs.readdir(directory, { withFileTypes: true }) }
  catch (error) { if (error.code === 'ENOENT') return; throw error }
  for (const file of files) {
    const match = /^([0-9a-f]{64})\.awaiting-receipt\.json$/.exec(file.name)
    if (file.isFile() && match) {
      try { await collectReplyReceipt(context, match[1]) }
      catch { /* Unconfirmed transactions and interrupted reads remain pending. */ }
    }
  }
}

module.exports = { walletChain, localTransferRelay, checkPair, readVmCode: vmDrive.readCode, reviewPairedReply,
  approvePairedReply, collectPendingReplies, prepareWalletDeliveries, vmDrive, deliverToConnectedVm, manageVmDrive, selectVmDrive }
