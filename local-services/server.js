'use strict'

// Finney local protocol services (development only).
//
// Loopback development service. FINNEY_LOCAL_RELAY_DATA selects a directory
// for durable message deliveries, profiles, and public registry records.

const http = require('http')
const crypto = require('crypto')
const fs = require('fs')
const path = require('path')
const { WebSocketServer, WebSocket } = require('ws')
const {
  PublicKey,
  Networks,
  Transaction,
  HDPublicKey,
  PrivateKey,
  crypto: bitcoreCrypto,
} = require('bitcore-lib-xec')

const relayPb = require('../src/cashweb/relay/relay_pb')
const wrapperPb = require('../src/cashweb/signed_payload/payload_pb')

const HOST = '127.0.0.1'
const parentPort = process.parentPort
const TOKEN = require('../scripts/local-development-token')()
const NETWORK = process.env.FINNEY_RELAY_NETWORK || (process.env.FINNEY_TESTNET_BUILD === '1' ? 'testnet' : 'xec-livenet')
if (!['xec-livenet', 'testnet'].includes(NETWORK)) throw Error('Unsupported local relay network')
const services = require('../src/utils/network-services')(NETWORK === 'testnet')
const RELAY_PORT = Number(process.env.FINNEY_RELAY_PORT || services.relayPort)
const REGISTRY_PORT = Number(process.env.FINNEY_REGISTRY_PORT || services.registryPort)

// The Electron renderer registers this explicit eCash network during Quasar
// boot. The standalone local relay is a separate Node process, so it must
// register the same network itself before it can turn identity public keys
// into ecash: addresses or derive recipient-spendable stamp keys. alpha.13
// omitted this registration, which made every real message fail HTTP 400
// with an invalid/unknown-network error after its stamp transaction broadcast.
if (!Networks.get(NETWORK)) {
  Networks.add({
    name: NETWORK,
    alias: 'xec-mainnet',
    prefix: 'ecash',
    pubkeyhash: 0,
    privatekey: 0x80,
    scripthash: 5,
    xpubkey: 0x0488b21e,
    xprivkey: 0x0488ade4,
    networkMagic: 0xe3e1f3e8,
    port: 8333,
    dnsSeeds: [],
  })
}
const SERVICE_LOG = process.env.FINNEY_LOCAL_RELAY_LOG || path.resolve(__dirname, '..', 'finney-local-services.log')

function serviceLog(line) {
  try {
    fs.appendFileSync(SERVICE_LOG, `${new Date().toISOString()} ${line}\n`)
  } catch (_) {
    // Development diagnostics must never take down the relay.
  }
}

try {
  fs.writeFileSync(SERVICE_LOG, `${new Date().toISOString()} Finney local services started\n`)
} catch (_) {}

const MAX_PROFILE_BYTES = 2 * 1024 * 1024
const MAX_MESSAGE_SET_BYTES = 8 * 1024 * 1024
const MAX_REGISTRY_BYTES = 2 * 1024 * 1024
const MAX_FORUM_BYTES = 2 * 1024 * 1024

const mailboxDirectory = process.env.FINNEY_LOCAL_RELAY_DATA
const mailboxes = require('./mailbox-store')(mailboxDirectory && path.join(mailboxDirectory, NETWORK))
const { profiles, registryKeys } = mailboxes
const forumMessages = new Map()
const sockets = new Map()

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', parentPort ? 'finney-testnet://wallet' : '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Authorization,Content-Type')
  res.setHeader('Cache-Control', 'no-store')
}

function send(res, status, body, contentType = 'application/octet-stream') {
  cors(res)
  res.statusCode = status
  res.setHeader('Content-Type', contentType)
  res.end(body)
}

function json(res, status, value) {
  send(res, status, Buffer.from(JSON.stringify(value)), 'application/json')
}

function isAuthorized(req, url) {
  const header = req.headers.authorization
  const query = url.searchParams.get('access_token')
  return header === TOKEN || query === TOKEN
}

async function readPairedFile(file, limit) {
  const handle = await fs.promises.open(file, 'r')
  let raw
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || !stat.size || stat.size > limit) throw Error('Invalid paired file size')
    raw = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < raw.length) {
      const { bytesRead } = await handle.read(raw, offset, raw.length - offset, offset)
      if (!bytesRead) throw Error('Incomplete paired file')
      offset += bytesRead
    }
  } finally { await handle.close() }
  return raw
}

// Only the configured, content-addressed card can be read through this route.
async function pairedContact(walletAddress) {
  const file = process.env.FINNEY_PAIRED_CONTACT_FILE
  if (!file) return null
  const name = path.basename(file)
  if (!/^[0-9a-f]{64}\.finney-contact\.json$/.test(name)) throw Error('Invalid paired contact filename')
  const raw = await readPairedFile(file, 6 * 1024 * 1024)
  if (sha256(raw).toString('hex') !== name.slice(0, 64)) throw Error('Paired contact file changed')
  const record = JSON.parse(raw.toString('utf8'))
  if (Object.keys(record).sort().join(',') !== 'address,format,profile,registry' ||
      record.format !== 'finney-public-contact-v1' || !/^ectest:[a-z0-9]+$/.test(record.address) ||
      record.address === walletAddress) throw Error('Invalid paired contact')
  for (const value of [record.registry, record.profile]) {
    if (typeof value !== 'string') throw Error('Invalid signed contact record')
    const bytes = Buffer.from(value, 'base64')
    if (!bytes.length || bytes.length > MAX_PROFILE_BYTES || bytes.toString('base64') !== value ||
        addressFromPubKey(wrapperPb.SignedPayload.deserializeBinary(bytes).getPublicKey_asU8()) !== record.address)
      throw Error('Paired contact identity mismatch')
  }
  return record
}

async function pairedFunding(walletAddress) {
  const file = process.env.FINNEY_PAIRED_FUNDING_FILE
  if (!file) return null
  if (path.basename(file) !== walletAddress.slice('ectest:'.length) + '.finney-funding.json')
    throw Error('Unexpected paired funding filename')
  const { maxSnapshotBytes, reviewFunding } = require('../src/utils/testnet-funding')
  const snapshot = JSON.parse((await readPairedFile(file, maxSnapshotBytes)).toString('utf8'))
  reviewFunding(snapshot, walletAddress)
  if (Object.keys(snapshot).sort().join(',') !== 'address,format,observedAt,outputScript,outputs,tipHash,tipHeight' ||
      snapshot.outputs.some(coin => Object.keys(coin).sort().join(',') !== 'blockHeight,outIdx,rawTx,sats,txid'))
    throw Error('Unexpected paired funding fields')
  return snapshot
}

async function pairedBalance(owner) {
  const fundingFile = process.env.FINNEY_PAIRED_FUNDING_FILE
  if (!fundingFile || process.env.FINNEY_PAIRED_OFFLINE_HISTORY !== '1') return
  if (path.basename(fundingFile) !== owner.slice(7) + '.finney-funding.json')
    throw Error('Unexpected funding file for paired balance')
  const card = await pairedContact(owner)
  if (!card) return
  const file = path.join(path.dirname(fundingFile), owner.slice(7) + '.finney-balance.json')
  const { maxSnapshotBytes, inspectPairedBalance } = require('../src/utils/testnet-funding')
  const bytes = await readPairedFile(file, maxSnapshotBytes).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return null
  })
  if (!bytes) return null
  const record = JSON.parse(bytes.toString('utf8'))
  inspectPairedBalance(record, owner, card.address)
  return record
}

const oversizedRequestSockets = new WeakSet()
const pendingHttpRequests = new WeakMap()

function canUpgrade(req) {
  return !oversizedRequestSockets.has(req.socket) &&
    !pendingHttpRequests.has(req.socket)
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let oversized = false
    req.on('data', chunk => {
      if (oversized) return
      size += chunk.length
      if (size > maxBytes) {
        oversized = true
        chunks.length = 0
        if (req.socket) oversizedRequestSockets.add(req.socket)
        req.pause()
        reject(Object.assign(new Error('request too large'), { statusCode: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (!oversized) resolve(Buffer.concat(chunks))
    })
    req.on('error', reject)
  })
}

function normalizeAddress(raw) {
  try {
    return decodeURIComponent(raw)
  } catch (_) {
    return raw
  }
}

function digestHex(bytes) {
  return Buffer.from(bytes).toString('hex')
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(Buffer.from(bytes)).digest()
}

function addressFromPubKey(bytes) {
  return PublicKey.fromBuffer(Buffer.from(bytes))
    .toAddress(NETWORK)
    .toCashAddress()
}

function verifyMessageEnvelope(message, destinationAddress) {
  const destinationKey = message.getDestinationPublicKey_asU8()
  if (!destinationKey || destinationKey.length === 0) {
    throw new Error('missing destination public key')
  }
  if (addressFromPubKey(destinationKey) !== destinationAddress) {
    throw new Error('destination address does not match message public key')
  }

  const payload = message.getPayload_asU8()
  const claimedDigest = message.getPayloadDigest_asU8()
  if (payload.length > 0) {
    const computed = sha256(payload)
    if (claimedDigest.length > 0 && !computed.equals(Buffer.from(claimedDigest))) {
      throw new Error('payload digest mismatch')
    }
    // Old constructors do not always populate payload_digest before the relay.
    // Normalize it here so retrieval and deletion have a stable identifier.
    if (claimedDigest.length === 0) {
      message.setPayloadDigest(computed)
    }
  }

  return digestHex(message.getPayloadDigest_asU8())
}

// Verify the original recipient-spendable stamp address derivation locally.
// This does not yet prove the transaction was accepted by XEC consensus; the
// recipient client still performs its own blockchain/UTXO checks. Production
// relay validation will add an XEC indexer check after this baseline works.
function verifyStampCommitment(message) {
  const stamp = message.getStamp()
  if (!stamp || stamp.getStampOutpointsList().length === 0) {
    return { total: 0, outputs: 0 }
  }

  const payloadDigest = Buffer.from(message.getPayloadDigest_asU8())
  const destinationPublicKey = PublicKey.fromBuffer(
    Buffer.from(message.getDestinationPublicKey_asU8()),
  )
  const digestPrivateKey = PrivateKey.fromBuffer(payloadDigest, NETWORK)
  const digestPublicKey = digestPrivateKey.toPublicKey()
  const stampPublicKey = PublicKey.fromPoint(
    digestPublicKey.point.add(destinationPublicKey.point),
  )
  const stampHdPublicKey = new HDPublicKey({
    publicKey: stampPublicKey.toBuffer(),
    depth: 0,
    network: NETWORK,
    childIndex: 0,
    chainCode: payloadDigest,
    parentFingerPrint: 0,
  })
    .deriveChild(44)
    .deriveChild(145)

  let total = 0
  let outputs = 0
  for (const [txIndex, stampOutpoints] of stamp
    .getStampOutpointsList()
    .entries()) {
    const tx = new Transaction(Buffer.from(stampOutpoints.getStampTx_asU8()))
    const txKey = stampHdPublicKey.deriveChild(txIndex)
    for (const [outputOrdinal, vout] of stampOutpoints
      .getVoutsList()
      .entries()) {
      if (vout >= tx.outputs.length) {
        throw new Error('stamp output index out of range')
      }
      const derivedPubKey = txKey.deriveChild(outputOrdinal).publicKey
      const expectedAddress = new PublicKey(
        bitcoreCrypto.Point.pointToCompressed(derivedPubKey.point),
      ).toAddress(NETWORK)
      const actualAddress = tx.outputs[vout].script.toAddress(NETWORK)
      if (!actualAddress.toBuffer().equals(expectedAddress.toBuffer())) {
        throw new Error('stamp output does not match recipient commitment')
      }
      total += tx.outputs[vout].satoshis
      outputs += 1
    }
  }
  return { total, outputs }
}

function messagePage(messages) {
  const page = new relayPb.MessagePage()
  page.setMessagesList(messages)
  if (messages.length > 0) {
    const first = messages[0]
    const last = messages[messages.length - 1]
    page.setStartTime(first.getReceivedTime())
    page.setEndTime(last.getReceivedTime())
    page.setStartDigest(first.getPayloadDigest_asU8())
    page.setEndDigest(last.getPayloadDigest_asU8())
  }
  return Buffer.from(page.serializeBinary())
}

function notifyMailbox(address, message) {
  const clients = sockets.get(address)
  if (!clients) return
  const raw = Buffer.from(message.serializeBinary())
  for (const ws of clients) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(raw)
    }
  }
}

async function queuePairedOutgoing(address, validated) {
  const owner = process.env.FINNEY_PAIRED_WALLET_ADDRESS
  const directory = process.env.FINNEY_PAIRED_OUTBOX
  if (NETWORK !== 'testnet' || !directory || !owner || !process.env.FINNEY_PAIRED_CONTACT_FILE) return
  const selected = validated.filter(({ message, stampTotal }) => stampTotal === 546 &&
    message.getScheme() === 1 && message.getStamp().getStampOutpointsList().length === 1 &&
    message.getSourcePublicKey_asU8().length && addressFromPubKey(message.getSourcePublicKey_asU8()) === owner)
  if (!selected.length || (await pairedContact(owner)).address !== address) return
  if (!path.isAbsolute(directory)) throw Error('Expected an absolute paired outbox path')
  const { publishCandidate } = require('./paid-message-transfer')
  await fs.promises.mkdir(directory, { recursive: true })
  for (const { message } of selected) {
    const copy = relayPb.Message.deserializeBinary(message.serializeBinary())
    // Receipt time belongs to the local mailbox and can differ on a retry.
    copy.setReceivedTime(0)
    const set = new relayPb.MessageSet()
    set.addMessages(copy)
    const stamp = copy.getStamp().getStampOutpointsList()[0]
    const txid = new Transaction(Buffer.from(stamp.getStampTx_asU8())).txid
    await publishCandidate(directory, { sender: owner, recipient: address, txid }, set.serializeBinary())
  }
}

async function storeMessages(address, incoming, opticalReceipt, fromWallet = false) {
  const validated = incoming.map(message => {
    const digest = verifyMessageEnvelope(message, address)
    const { total } = verifyStampCommitment(message)
    return { message, digest, stampTotal: total }
  })
  let receipt
  if (opticalReceipt) {
    if (validated.length !== 1) throw Error('Expected one paired payment')
    const [{ message, digest }] = validated
    receipt = { ...opticalReceipt, payloadDigest: digest, pairedCard: path.basename(process.env.FINNEY_PAIRED_CONTACT_FILE),
      stampSha256: sha256(message.getStamp().serializeBinary()).toString('hex') }
  }
  const accepted = await mailboxes.add(address, validated, receipt)
  for (const message of accepted) {
    try { notifyMailbox(address, message) }
    catch { console.error('[relay] unable to notify mailbox') }
  }
  if (accepted.length) serviceLog(`[relay] accepted ${accepted.length} message(s)`)
  if (fromWallet) {
    try { await queuePairedOutgoing(address, validated) }
    catch {
      // Keep the wallet's existing paid operation retryable if the paired
      // media or disk is temporarily unavailable. Never submit a second stamp.
      throw Object.assign(Error('Unable to queue the paid message for the paired wallet'), { statusCode: 503 })
    }
  }
}

// This directory is a trusted host-confirmed queue (read-only media in the
// offline guest). Never treat files from a peer's unverified outbox as receipts.
function watchConfirmedInbox(directory, owner) {
  if (!directory) return
  if (NETWORK !== 'testnet' || !mailboxDirectory || !path.isAbsolute(directory) ||
      !/^ectest:[a-z0-9]+$/.test(owner || '') || !process.env.FINNEY_PAIRED_CONTACT_FILE)
    throw Error('The confirmed inbox needs a paired testnet wallet and durable mailbox')
  const { loadTransfer, readConfirmedEnvelope } = require('./paid-message-transfer')
  let issueReported = false
  async function scan() {
    let hadIssue = false
    let stage = 'list directory', issue
    function recordIssue(error) {
      hadIssue = true
      const code = String(error?.code || '')
      issue ||= stage + (/^[A-Z_0-9]{2,40}$/.test(code) ? ' (' + code + ')' : '')
    }
    try {
      let peer
      for await (const entry of await fs.promises.opendir(directory)) {
        const name = /^([0-9a-f]{64})\.finney-message\.json$/.exec(entry.name)
        if (!entry.isFile() || !name || mailboxes.hasTransferReceipt(owner, name[1])) continue
        stage = 'read paired contact'
        peer ||= await pairedContact(owner)
        const expected = { sender: peer.address, recipient: owner, txid: name[1] }
        try {
          stage = 'read transfer file'
          const { envelope, receipt } = await loadTransfer(directory, expected.txid)
          if (receipt.sender === owner && receipt.recipient === peer.address) continue
          stage = 'check confirmed envelope'
          const set = readConfirmedEnvelope(expected, envelope, receipt)
          stage = 'store confirmed message'
          await storeMessages(owner, set.getMessagesList(), { ...expected, network: 'ectest', height: receipt.height })
        } catch (error) { recordIssue(error) }
        stage = 'list directory'
      }
    } catch (error) {
      // The read-only disc may be absent while the host changes media.
      if (error.code !== 'ENOENT') recordIssue(error)
    }
    if (hadIssue && !issueReported) serviceLog('[relay] unable to import a paired inbox record during ' + issue)
    issueReported = hadIssue
    setTimeout(scan, 2000).unref()
  }
  void scan()
}

async function relayHandler(req, res) {
  cors(res)
  if (req.method === 'OPTIONS') return send(res, 204, Buffer.alloc(0))

  const url = new URL(req.url, `http://${HOST}:${RELAY_PORT}`)
  const parts = url.pathname.split('/').filter(Boolean)

  if (req.method === 'GET' && parts.length === 3 && parts[0] === 'paired-incoming') {
    if (req.headers.authorization !== TOKEN) return send(res, 401, Buffer.alloc(0))
    const [, owner, txid] = parts
    if (NETWORK !== 'testnet' || process.env.FINNEY_PAIRED_OFFLINE_HISTORY !== '1' ||
        !process.env.FINNEY_PAIRED_CONFIRMED_INBOX || !process.env.FINNEY_PAIRED_CONTACT_FILE ||
        owner !== process.env.FINNEY_PAIRED_WALLET_ADDRESS || !/^[0-9a-f]{64}$/.test(txid))
      return send(res, 404, Buffer.alloc(0))
    const proof = mailboxes.transferReceipt(owner, txid)
    if (!proof || proof.pairedCard !== path.basename(process.env.FINNEY_PAIRED_CONTACT_FILE))
      return send(res, 404, Buffer.alloc(0))
    return json(res, 200, proof)
  }

  if (req.method === 'GET' && parts.length === 3 && parts[0] === 'paired-payment') {
    if (req.headers.authorization !== TOKEN) return send(res, 401, Buffer.alloc(0))
    const [, owner, txid] = parts
    const directory = process.env.FINNEY_PAIRED_CONFIRMED_INBOX
    if (NETWORK !== 'testnet' || process.env.FINNEY_PAIRED_OFFLINE_HISTORY === '0' || !directory || !path.isAbsolute(directory) ||
        owner !== process.env.FINNEY_PAIRED_WALLET_ADDRESS || !/^ectest:[a-z0-9]+$/.test(owner) ||
        !/^[0-9a-f]{64}$/.test(txid)) return send(res, 404, Buffer.alloc(0))
    try {
      const peer = await pairedContact(owner)
      if (!peer) return send(res, 404, Buffer.alloc(0))
      const { loadTransfer, readConfirmedEnvelope } = require('./paid-message-transfer')
      const { receipt, envelope } = await loadTransfer(directory, txid)
      readConfirmedEnvelope({ sender: owner, recipient: peer.address, txid }, envelope, receipt)
      return json(res, 200, { ...receipt, envelopeSha256: sha256(envelope).toString('hex') })
    } catch (error) {
      return send(res, error.code === 'ENOENT' ? 404 : 422, Buffer.alloc(0))
    }
  }

  if (req.method === 'GET' && parts.length === 2 && ['paired-contact', 'paired-funding', 'paired-balance'].includes(parts[0])) {
    if (req.headers.authorization !== TOKEN) return send(res, 401, Buffer.alloc(0))
    const owner = normalizeAddress(parts[1])
    if (NETWORK !== 'testnet' || !/^ectest:[a-z0-9]+$/.test(owner) || owner !== process.env.FINNEY_PAIRED_WALLET_ADDRESS)
      return send(res, 404, Buffer.alloc(0))
    try {
      const readers = { 'paired-contact': pairedContact, 'paired-funding': pairedFunding, 'paired-balance': pairedBalance }
      const record = await readers[parts[0]](owner)
      if (parts[0] === 'paired-balance' && record === null) return send(res, 204, Buffer.alloc(0))
      return record ? json(res, 200, record) : send(res, 404, Buffer.alloc(0))
    } catch (error) {
      if (error.code === 'ENOENT') return send(res, 404, Buffer.alloc(0))
      throw error
    }
  }

  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, {
      service: 'finney-local-relay',
      status: 'ok',
      profiles: profiles.size,
      mailboxes: mailboxes.size,
    })
  }

  if (parts[0] === 'profiles' && parts[1]) {
    const address = normalizeAddress(parts.slice(1).join('/'))
    if (req.method === 'GET') {
      const raw = profiles.get(address)
      return raw ? send(res, 200, raw) : send(res, 404, Buffer.alloc(0))
    }
    if (req.method === 'PUT') {
      if (!isAuthorized(req, url)) return send(res, 401, Buffer.alloc(0))
      const raw = await readBody(req, MAX_PROFILE_BYTES)
      wrapperPb.SignedPayload.deserializeBinary(raw)
      await profiles.set(address, raw)
      return send(res, 204, Buffer.alloc(0))
    }
  }

  // Development-only preflight. It runs the exact same envelope/stamp
  // validation as delivery, but does not store or notify anything. This lets
  // the client prove that the relay will accept a paid message BEFORE the XEC
  // transaction is broadcast.
  if (parts[0] === 'validate' && parts[1] === 'messages' && parts[2] && req.method === 'PUT') {
    const address = normalizeAddress(parts.slice(2).join('/'))
    const raw = await readBody(req, MAX_MESSAGE_SET_BYTES)
    const set = relayPb.MessageSet.deserializeBinary(raw)
    const incoming = set.getMessagesList()
    if (incoming.length === 0) return send(res, 400, Buffer.from('empty message set'))
    for (const message of incoming) {
      verifyMessageEnvelope(message, address)
      verifyStampCommitment(message)
    }
    serviceLog(`[preflight] accepted ${incoming.length} message(s)`)
    return send(res, 204, Buffer.alloc(0))
  }

  if (parts[0] === 'messages' && parts[1]) {
    const address = normalizeAddress(parts.slice(1).join('/'))
    if (req.method === 'GET') {
      if (!isAuthorized(req, url)) return send(res, 401, Buffer.alloc(0))
      const start = Number(url.searchParams.get('start_time') || 0)
      const end = Number(url.searchParams.get('end_time') || Number.MAX_SAFE_INTEGER)
      const messages = mailboxes.messages(address)
      const selected = messages.filter(message => {
        const t = message.getReceivedTime()
        return t >= start && t <= end
      })
      return send(res, 200, messagePage(selected))
    }

    if (req.method === 'PUT') {
      const raw = await readBody(req, MAX_MESSAGE_SET_BYTES)
      const set = relayPb.MessageSet.deserializeBinary(raw)
      const incoming = set.getMessagesList()
      if (incoming.length === 0) return send(res, 400, Buffer.from('empty message set'))

      await storeMessages(address, incoming, undefined, req.headers.authorization === TOKEN)
      return send(res, 204, Buffer.alloc(0))
    }

    if (req.method === 'DELETE') {
      if (!isAuthorized(req, url)) return send(res, 401, Buffer.alloc(0))
      const digest = url.searchParams.get('digest') || ''
      await mailboxes.remove(address,digest)
      return send(res, 204, Buffer.alloc(0))
    }
  }

  if (parts[0] === 'payloads' && parts[1] && req.method === 'GET') {
    if (!isAuthorized(req, url)) return send(res, 401, Buffer.alloc(0))
    const address = normalizeAddress(parts.slice(1).join('/'))
    const digest = url.searchParams.get('digest') || ''
    const raw = mailboxes.payload(address,digest)
    return raw ? send(res, 200, raw) : send(res, 404, Buffer.alloc(0))
  }

  return send(res, 404, Buffer.alloc(0))
}

async function registryHandler(req, res) {
  cors(res)
  if (req.method === 'OPTIONS') return send(res, 204, Buffer.alloc(0))

  const url = new URL(req.url, `http://${HOST}:${REGISTRY_PORT}`)
  const parts = url.pathname.split('/').filter(Boolean)

  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, {
      service: 'finney-local-registry',
      status: 'ok',
      keys: registryKeys.size,
      forumMessages: forumMessages.size,
    })
  }

  if (parts[0] === 'keys' && parts[1]) {
    const address = normalizeAddress(parts.slice(1).join('/'))
    if (req.method === 'GET') {
      const raw = registryKeys.get(address)
      return raw ? send(res, 200, raw) : send(res, 404, Buffer.alloc(0))
    }
    if (req.method === 'PUT') {
      if (!isAuthorized(req, url)) return send(res, 401, Buffer.alloc(0))
      const raw = await readBody(req, MAX_REGISTRY_BYTES)
      wrapperPb.SignedPayload.deserializeBinary(raw)
      await registryKeys.set(address, raw)
      return send(res, 204, Buffer.alloc(0))
    }
  }

  if (parts[0] === 'messages' && !parts[1]) {
    if (req.method === 'GET') {
      const from = Number(url.searchParams.get('from') || 0)
      const to = Number(url.searchParams.get('to') || Number.MAX_SAFE_INTEGER)
      const topic = url.searchParams.get('topic') || ''
      const set = new wrapperPb.SignedPayloadSet()
      for (const item of forumMessages.values()) {
        // Keep the local baseline deliberately permissive; the client performs
        // the forum-specific parse. Topic/time indexing is deferred until the
        // forum path is part of the test milestone.
        if (topic || from || to) set.addItems(item)
      }
      return send(res, 200, Buffer.from(set.serializeBinary()))
    }
    if (req.method === 'PUT') {
      const raw = await readBody(req, MAX_FORUM_BYTES)
      const item = wrapperPb.SignedPayload.deserializeBinary(raw)
      const payload = item.getPayload_asU8()
      const digest = payload.length ? sha256(payload).toString('hex') : sha256(raw).toString('hex')
      forumMessages.set(digest, item)
      return send(res, 204, Buffer.alloc(0))
    }
  }

  if (parts[0] === 'messages' && parts[1] && req.method === 'GET') {
    const item = forumMessages.get(parts[1])
    return item
      ? send(res, 200, Buffer.from(item.serializeBinary()))
      : send(res, 404, Buffer.alloc(0))
  }

  return send(res, 404, Buffer.alloc(0))
}

function safeHandler(handler) {
  async function serve(req, res) {
    if (req.socket?.destroyed || oversizedRequestSockets.has(req.socket)) return
    try {
      await handler(req, res)
    } catch (err) {
      const status = err?.statusCode || 400
      const responseStatus =
        Number.isInteger(status) && status >= 400 && status <= 599
          ? status
          : 'unknown'
      const line = '[local-services] Request handler failed (status ' + responseStatus + ')'
      console.error(line)
      serviceLog(line)
      if (!res.headersSent) {
        if (status === 413) {
          // Flush the rejection before closing the connection.
          res.setHeader('Connection', 'close')
        }
        const body = typeof err?.message === 'string' ? err.message : 'error'
        send(res, responseStatus === 'unknown' ? 400 : responseStatus, Buffer.from(body))
      } else res.end()
    }
  }

  return (req, res) => {
    const socket = req.socket
    if (!socket) return serve(req, res)
    // Apply requests on this connection in order. The parser can emit a
    // pipelined request before the first body has been fully admitted.
    const previous = pendingHttpRequests.get(socket)
    const operation = previous
      ? previous.then(() => serve(req, res))
      : serve(req, res)
    pendingHttpRequests.set(socket, operation)
    const finished = () => {
      if (pendingHttpRequests.get(socket) === operation) {
        pendingHttpRequests.delete(socket)
      }
    }
    void operation.then(finished, finished)
  }
}

const relayServer = http.createServer(
  { shouldUpgradeCallback: canUpgrade },
  safeHandler(relayHandler),
)
const registryServer = http.createServer(safeHandler(registryHandler))
const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_SET_BYTES })

relayServer.on('upgrade', (req, socket, head) => {
  // Earlier Node 24 releases do not support shouldUpgradeCallback.
  if (!canUpgrade(req)) {
    socket.destroy()
    return
  }
  const url = new URL(req.url, `http://${HOST}:${RELAY_PORT}`)
  const parts = url.pathname.split('/').filter(Boolean)
  if (parts[0] !== 'ws' || !parts[1] || !isAuthorized(req, url)) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  const address = normalizeAddress(parts.slice(1).join('/'))
  wss.handleUpgrade(req, socket, head, ws => {
    ws.finneyAddress = address
    wss.emit('connection', ws, req)
  })
})

wss.on('connection', ws => {
  const address = ws.finneyAddress
  const set = sockets.get(address) || new Set()
  set.add(ws)
  sockets.set(address, set)
  console.log('[relay] websocket opened')
  ws.on('close', () => {
    set.delete(ws)
    if (set.size === 0) sockets.delete(address)
  })
})

function listen(server, port, label) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, HOST, () => {
      server.removeListener('error', reject)
      console.log(`${label}: http://${HOST}:${server.address().port}`)
      resolve()
    })
  })
}

console.log('Finney local services (development only)')
console.log(mailboxDirectory ? 'Storage: durable local mailboxes.' : 'Storage: memory only.')
console.log('Binding: loopback only (127.0.0.1).')
console.log(`Diagnostics: ${SERVICE_LOG}`)
mailboxes.open().then(async () => {
  watchConfirmedInbox(process.env.FINNEY_PAIRED_CONFIRMED_INBOX, process.env.FINNEY_PAIRED_WALLET_ADDRESS)
  await Promise.all([listen(relayServer, RELAY_PORT, 'Relay'), listen(registryServer, REGISTRY_PORT, 'Registry')])
  if (parentPort) parentPort.postMessage(RELAY_PORT === 0
    ? { type: 'inbox-ready', relayPort: relayServer.address().port } : 'inbox-ready')
}).catch(error => {
  const code = String(error?.code || '')
  serviceLog('[relay] startup failed' + (/^[A-Z_0-9]{2,40}$/.test(code) ? ' (' + code + ')' : ''))
  console.error('Unable to open local mailbox storage or listen on the configured ports')
  void shutdown(1)
})

let stopping = false
async function shutdown(code = 0) {
  if (stopping) return
  stopping = true
  console.log('\nStopping Finney local services...')
  for (const set of sockets.values()) for (const ws of set) ws.terminate()
  try {
    await Promise.all([relayServer, registryServer].map(server =>
      new Promise(resolve => server.close(resolve))))
    await mailboxes.close()
  } catch { code = 1 }
  process.exit(code)
}

process.on('SIGINT', () => { void shutdown() })
process.on('SIGTERM', () => { void shutdown() })
if (parentPort) parentPort.on('message', event => {
  if (event.data === 'close-inbox') void shutdown()
})
