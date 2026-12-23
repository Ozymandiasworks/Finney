import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'

const require = createRequire(import.meta.url)

function refuse() { throw new Error('SESSION_REGRESSION_GUARD_FAILED') }

function hashFile(filename) {
  const info = fs.lstatSync(filename)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 ||
      fs.realpathSync.native(filename).toLowerCase() !== path.resolve(filename).toLowerCase()) {
    refuse()
  }
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
}

// Admission runs before loading the client, generated protobuf or native package.
if (process.version !== 'v24.19.0' || process.versions.electron ||
    process.argv.length !== 2 || process.execArgv.length !== 0 ||
    Object.keys(process.env).some(name => /^(FINNEY_|ELECTRON_|NODE_)/i.test(name))) refuse()
if (process.execPath.toLowerCase() !== 'c:\\program files\\nodejs\\node.exe' ||
    hashFile(process.execPath) !== '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237') refuse()
require('../../a1/guest').requireGuest('offline')
const sourceRoot = fs.realpathSync.native(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..'))
if (sourceRoot.toLowerCase() !== 'c:\\finneya1lab\\source') refuse()
const signalRoot = path.join(sourceRoot, 'node_modules/@signalapp/libsignal-client')
const entry = require.resolve('@signalapp/libsignal-client')
if (entry.toLowerCase() !== path.join(signalRoot, 'dist/index.js').toLowerCase()) refuse()
const pinned = {
  'package.json': 'b5783355faf7bdd221067b6b9cc305a96e72a14501c123c8910d7e675da186a1',
  'dist/index.js': 'b37a4474bb084db142241fae74c2dfb74bd89441946f75ebc90f1b44b2cd1ce1',
  'dist/index.d.ts': '049566a537ee60337af8ab40a5098d29dd2b1654711301cda564a70c01230688',
  'prebuilds/win32-x64/@signalapp+libsignal-client.node': '6532d45c189d37da4ef74a5b87c094951b7044d0f4061132d9ce5cd484d65cef',
}
for (const [relative, expected] of Object.entries(pinned)) {
  if (hashFile(path.join(signalRoot, relative)) !== expected) refuse()
}
if (JSON.parse(fs.readFileSync(path.join(signalRoot, 'package.json'), 'utf8')).version !== '0.102.1') refuse()
const protobufRoot = path.join(sourceRoot, 'node_modules/google-protobuf')
if (hashFile(path.join(protobufRoot, 'package.json')) !==
    'fd1817b0624ef2a24e7047ef52f80d2fff92e70ebec9c21b741f2db1427900ce' ||
    JSON.parse(fs.readFileSync(path.join(protobufRoot, 'package.json'), 'utf8')).version !== '3.19.1' ||
    require.resolve('google-protobuf').toLowerCase() !==
      path.join(protobufRoot, 'google-protobuf.js').toLowerCase()) refuse()
// Exact raw hashes: host LF source and observed guest CRLF copy. No normalization fallback.
const relayHashes = new Set([
  'c1a5d30cd8a760f03415f27f31336b09fa1faa1f5dbd3997fb2edde26b8ed800',
  '1b6ec5f60dd3fd7673bf2aaa207343a11c8ca6ed50a8627df02cd1e14ebe39ec',
])
if (!relayHashes.has(hashFile(path.join(sourceRoot, 'src/cashweb/relay/relay_pb.js')))) refuse()

const signal = await import(pathToFileURL(entry).href)
const { createEphemeralClient } = require('../client')
const { createArtifactStore } = require('../../message-artifacts/artifact-store')

test('independent native endpoints release committed exact artifacts and refuse sender reuse after ambiguity', async () => {
  const parent = fs.realpathSync.native('C:\\FinneyA1Lab\\fixtures')
  if (parent.toLowerCase() !== 'c:\\finneya1lab\\fixtures') refuse()
  const rootA = fs.mkdtempSync(path.join(parent, 'finney-session-a-'))
  const rootB = fs.mkdtempSync(path.join(parent, 'finney-session-b-'))
  assert.notEqual(rootA.toLowerCase(), rootB.toLowerCase())
  const storeA = createArtifactStore({ root: rootA, network: 'xec-regtest', profile: 'client-a' })
  const storeB = createArtifactStore({ root: rootB, network: 'xec-regtest', profile: 'client-b' })
  let encryptions = 0
  let completedEncryptions = 0
  let failAfterPut = false
  let orphanId = null
  let lastStoredA = null
  let lastStoredB = null
  const countedSignal = Object.freeze({ ...signal,
    async signalEncrypt(...args) {
      encryptions += 1
      const result = await signal.signalEncrypt(...args)
      completedEncryptions += 1
      return result
    },
  })
  const faultableStoreA = Object.freeze({
    put(bytes) {
      const id = storeA.put(bytes)
      lastStoredA = id
      if (failAfterPut) {
        orphanId = id
        throw new Error('SYNTHETIC_POST_WRITE_FAILURE')
      }
      return id
    },
    get(id) { return storeA.get(id) },
  })
  const observedStoreB = Object.freeze({
    put(bytes) {
      const id = storeB.put(bytes)
      lastStoredB = id
      return id
    },
    get(id) { return storeB.get(id) },
  })
  const addressA = signal.ProtocolAddress.new(randomUUID(), 1)
  const addressB = signal.ProtocolAddress.new(randomUUID(), 1)
  let a
  let b
  try {
    a = await createEphemeralClient({ signal: countedSignal, address: addressA, artifactStore: faultableStoreA })
    b = await createEphemeralClient({ signal, address: addressB, artifactStore: observedStoreB })
    // Bootstrap independently captures each endpoint's public identity before bundle transfer.
    const pinA = Buffer.from(a.publicBundle.identityKey)
    const pinB = Buffer.from(b.publicBundle.identityKey)
    assert.ok(!pinA.equals(pinB), 'fresh fixture identities differ')
    const wrongPin = Buffer.from(pinA)
    wrongPin[1] ^= 1
    await assert.rejects(b.bindPeer({ address: addressA, bundle: a.publicBundle,
      expectedIdentityKey: wrongPin }), { code: 'SESSION_PEER_MISMATCH' })
    await a.bindPeer({ address: addressB, bundle: b.publicBundle, expectedIdentityKey: pinB })
    await b.bindPeer({ address: addressA, bundle: a.publicBundle, expectedIdentityKey: pinA })
    await assert.rejects(a.bindPeer({ address: addressA, bundle: a.publicBundle,
      expectedIdentityKey: pinA }), { code: 'SESSION_PEER_ALREADY_BOUND' })

    await assert.rejects(a.prepareText('\ud800'), { code: 'SESSION_INVALID_TEXT' })
    assert.equal(encryptions, 0)
    const textA = '\uFEFFDisposable fixture A to B: hello \u{1f30e}'
    const preparation = a.prepareText(textA)
    await assert.rejects(a.prepareText('concurrent attempt'), { code: 'SESSION_BUSY' })
    const preparedA = await preparation
    assert.equal(preparedA.type, signal.CiphertextMessageType.PreKey)
    assert.deepEqual(Object.keys(preparedA).sort(), ['id', 'length', 'type'])
    assert.equal(encryptions, 1)
    // Successful reading requires A's committed prepared marker; B has no such marker.
    await assert.rejects(b.readPrepared(preparedA.id), { code: 'SESSION_UNKNOWN_PREPARATION' })
    const packetA = await a.readPrepared(preparedA.id)
    assert.ok(packetA.bytes.equals(storeA.get(preparedA.id)), 'handoff equals reopened sender artifact')
    assert.equal(packetA.bytes.length, preparedA.length)
    const retainedA = Buffer.from(packetA.bytes)
    packetA.bytes.fill(0)
    const deliveryA = await a.readPrepared(preparedA.id)
    assert.ok(deliveryA.bytes.equals(retainedA), 'returned bytes are independent copies')

    const tampered = Buffer.from(deliveryA.bytes)
    tampered[tampered.length - 1] ^= 1
    await assert.rejects(b.receive({ type: deliveryA.type, bytes: tampered }),
      { code: 'SESSION_AUTHENTICATION_FAILED' })
    assert.ok(await b.receive(deliveryA) === textA, 'peer receives the exact bounded text')
    const receivedId = lastStoredB
    assert.match(receivedId, /^[0-9a-f]{64}$/)
    assert.ok(storeB.get(receivedId).equals(retainedA), 'recipient artifact preserves exact ciphertext')
    assert.notEqual(receivedId, preparedA.id)
    // The accepted marker is already effective when plaintext has been released.
    await assert.rejects(b.receive(deliveryA), { code: 'SESSION_REPLAY' })

    const textB = 'Disposable fixture B reply to A'
    const preparedB = await b.prepareText(textB)
    assert.equal(preparedB.type, signal.CiphertextMessageType.Whisper)
    const packetB = await b.readPrepared(preparedB.id)
    assert.ok(packetB.bytes.equals(storeB.get(preparedB.id)), 'reply equals reopened sender artifact')
    assert.ok(await a.receive(packetB) === textB, 'independent sender state accepts the peer reply')
    assert.ok(storeA.get(lastStoredA).equals(packetB.bytes), 'reply recipient stored exact ciphertext before release')
    await assert.rejects(a.receive(packetB), { code: 'SESSION_REPLAY' })

    failAfterPut = true
    const before = encryptions
    let failedResult
    await assert.rejects(async () => { failedResult = await a.prepareText('must never be handed off') },
      { code: 'SESSION_SENDER_FAULTED' })
    assert.equal(failedResult, undefined)
    assert.equal(encryptions, before + 1)
    assert.equal(completedEncryptions, before + 1)
    assert.match(orphanId, /^[0-9a-f]{64}$/)
    assert.ok(storeA.get(orphanId).length > 0, 'orphan ciphertext remains preserved')
    await assert.rejects(a.prepareText('must not encrypt again'), { code: 'SESSION_FAULTED' })
    await assert.rejects(a.readPrepared(orphanId), { code: 'SESSION_FAULTED' })
    assert.equal(encryptions, before + 1)
  } finally {
    if (a) a.close()
    if (b) b.close()
    // Keep ciphertext-only fixture roots for inspection; no private state is exported.
  }
})
