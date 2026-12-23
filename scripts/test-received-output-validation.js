const assert = require('assert')
const fs = require('fs')
const Module = require('module')
const path = require('path')
const ts = require('typescript')
const { PrivateKey, PublicKey, Script, crypto } = require('bitcore-lib-xec')

const root = path.join(__dirname, '..')
process.env.NODE_PATH = root
Module._initPaths()

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
      esModuleInterop: true,
    },
  }).outputText
  module._compile(compiled, filename)
}

const { RelayClient } = require('../src/cashweb/relay/index.ts')
const { MessagePage, Payload } = require('../src/cashweb/relay/relay_pb')
const privateKey = new PrivateKey()
const output = {
  type: 'stamp',
  address: privateKey.toAddress().toCashAddress(),
  satoshis: 546,
  txId: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  outputIndex: 1,
  privKey: privateKey,
}

const outputScript = Script.buildPublicKeyHashOut(output.address).toHex()

async function validate(utxos, responseScript = outputScript) {
  const wallet = {
    chronikClient: {
      address(address) {
        assert.strictEqual(address, output.address)
        return { utxos: async () => ({ outputScript: responseScript, utxos }) }
      },
    },
  }
  return testRelay(wallet, {}).validateReceivedOutput(output, wallet)
}

const networkName = 'testnet'

function testRelay(wallet, messageStore) {
  return new RelayClient('https://finney.invalid', wallet, {
    networkName,
    getPubKey: () => null,
    messageStore,
  })
}

function validateStoredStampPositions() {
  const identityPrivKey = new PrivateKey('01'.repeat(32), networkName)
  const relay = testRelay({ identityPrivKey }, {})
  const digest = Buffer.alloc(32, 2)
  const publicRoot = relay.payloadConstructor
    .constructStampHDPublicKey(digest, identityPrivKey.toPublicKey())
    .deriveChild(44)
    .deriveChild(145)
  const txId = 'ab'.repeat(32)
  function stamp(transactionOrdinal, voutOrdinal, outputIndex) {
    const child = publicRoot
      .deriveChild(transactionOrdinal)
      .deriveChild(voutOrdinal).publicKey
    const compressed = new PublicKey(crypto.Point.pointToCompressed(child.point))
    return {
      outpoint: {
        type: 'stamp',
        txId,
        outputIndex,
        address: compressed.toAddress(networkName).toCashAddress(),
        satoshis: 546,
      },
      position: {
        outpointId: txId + '_' + outputIndex,
        transactionOrdinal,
        voutOrdinal,
      },
    }
  }
  function derive(outpoints, metadata = {}) {
    const stored = JSON.parse(
      JSON.stringify({ message: { outpoints }, ...metadata }),
    )
    return relay.deriveReceivedStampKeys(
      digest.toString('hex'),
      stored.message.outpoints,
      undefined,
      stored,
    ).map(({ persistedStamp }) => persistedStamp)
  }

  const original = [stamp(1, 0, 17), stamp(1, 1, 12), stamp(3, 0, 6)]
  const [first, second, third] = original
  const reordered = [third.outpoint, second.outpoint, first.outpoint]
  assert.deepStrictEqual(
    derive(reordered, {
      receivedStampPositions: [second.position, third.position, first.position],
    }),
    original.map(({ outpoint }) => outpoint),
  )
  assert.deepStrictEqual(derive(reordered), [])

  const historical = [stamp(0, 0, 17), stamp(0, 1, 12)]
  const oldOutpoints = historical.map(({ outpoint }) => outpoint)
  const oldPositions = historical.map(({ position }) => position)
  assert.deepStrictEqual(derive(oldOutpoints), oldOutpoints)
  assert.deepStrictEqual(
    derive(oldOutpoints, { receivedStampPositions: [oldPositions[0]] }),
    [],
  )
  assert.deepStrictEqual(
    derive(oldOutpoints, {
      receivedStampPositions: oldPositions.map(position => ({
        ...position,
        transactionOrdinal: 1,
      })),
    }),
    [],
  )
}

function deferred() {
  let resolve
  const promise = new Promise(complete => {
    resolve = complete
  })
  return { promise, resolve }
}

async function reach(entered, refresh) {
  await Promise.race([
    entered.promise,
    refresh.then(() => assert.fail('Refresh completed before the held operation')),
  ])
}

function receiptContextFixture() {
  const reconciled = []
  function side(tag, cursor) {
    const identityPrivKey = new PrivateKey(tag.repeat(32), networkName)
    const wallet = {
      identityPrivKey,
      myAddress: identityPrivKey.toAddress(networkName),
      async updateAllOutpoints() {
        reconciled.push(tag)
      },
    }
    const saved = []
    const store = {
      async mostRecentMessageTime() {
        return cursor
      },
      async getMessage() {
        return undefined
      },
      async saveMessage(message) {
        saved.push(message.index)
      },
    }
    return { wallet, store, saved }
  }
  const original = side('01', 10)
  const replacement = side('02', 20)
  const relay = testRelay(original.wallet, original.store)
  const page = new MessagePage()
  const requested = []
  const emitted = []
  relay.getMessages = async (address, cursor) => {
    requested.push([address, cursor])
    return page
  }
  relay.getRawPayload = () => assert.fail('Unexpected payload fetch')
  relay.events.on('receivedMessages', messages => {
    emitted.push(messages.map(message => message.index))
  })

  function makeReceipt() {
    const payload = new Payload()
    payload.setTimestamp(1)
    payload.addEntries(
      relay.messageConstructor.constructTextEntry({ text: 'fixture' }),
    )
    const sender = new PrivateKey('03'.repeat(32), networkName)
    const packet = relay.messageConstructor.constructMessage(
      {},
      payload.serializeBinary(),
      sender,
      original.wallet.identityPrivKey.toPublicKey(),
      0,
    )
    packet.message.setReceivedTime(11)
    page.addMessages(packet.message)
    return packet
  }

  function rebind() {
    relay.setWallet(replacement.wallet)
    relay.messageStore = replacement.store
  }

  return {
    relay, original, replacement, requested, emitted, reconciled, makeReceipt, rebind,
  }
}

async function validateRefreshRetryAfterCursorRebind() {
  const lab = receiptContextFixture()
  const cursor = deferred()
  const entered = deferred()
  lab.original.store.mostRecentMessageTime = () => {
    entered.resolve()
    return cursor.promise
  }
  const caller = { loaded: 0, retry: 0 }
  const refresh = () =>
    lab.relay.refresh().then(
      () => { caller.loaded += 1 },
      err => {
        caller.retry += 1
        return err
      },
    )

  const pending = refresh()
  await reach(entered, pending)
  lab.rebind()
  cursor.resolve(10)
  const error = await pending
  assert.strictEqual(error?.name, 'StaleRelayRefreshError')
  assert.deepStrictEqual(caller, { loaded: 0, retry: 1 })
  assert.deepStrictEqual(lab.requested, [])
  assert.deepStrictEqual(lab.emitted, [])
  assert.deepStrictEqual(lab.reconciled, [])

  assert.strictEqual(await refresh(), undefined)
  assert.deepStrictEqual(caller, { loaded: 1, retry: 1 })
  assert.deepStrictEqual(lab.requested, [
    [lab.relay.toAPIAddress(lab.replacement.wallet.myAddress), 20],
  ])
  assert.deepStrictEqual(lab.emitted, [[]])
  assert.deepStrictEqual(lab.reconciled, ['02'])
}

async function validateOriginalSaveDrainsWithoutStaleSuccess() {
  const lab = receiptContextFixture()
  const { payloadDigest } = lab.makeReceipt()
  const entered = deferred()
  const held = deferred()
  let completedSave = false
  const save = lab.original.store.saveMessage
  lab.original.store.saveMessage = async message => {
    await save(message)
    entered.resolve()
    await held.promise
    completedSave = true
  }
  const pending = lab.relay.refresh()
  await reach(entered, pending)
  assert.deepStrictEqual(lab.original.saved, [
    Buffer.from(payloadDigest).toString('hex'),
  ])

  lab.rebind()
  let settled = false
  const markSettled = () => { settled = true }
  void pending.then(markSettled, markSettled)
  await new Promise(resolve => setImmediate(resolve))
  assert.strictEqual(settled, false)
  assert.strictEqual(completedSave, false)
  held.resolve()
  await assert.rejects(pending, { name: 'StaleRelayRefreshError' })
  assert.strictEqual(completedSave, true)
  assert.strictEqual(lab.original.saved.length, 1)
  assert.deepStrictEqual(lab.replacement.saved, [])
  assert.deepStrictEqual(lab.emitted, [])
  assert.deepStrictEqual(lab.reconciled, [])
}

async function validateRebindDuringReceiptLookupStopsPayloadFetch() {
  const lab = receiptContextFixture()
  const { message, payloadDigest } = lab.makeReceipt()
  const payload = message.getPayload_asU8()
  message.setPayloadDigest(payloadDigest)
  message.setPayload(new Uint8Array())

  const entered = deferred()
  const lookup = deferred()
  lab.original.store.getMessage = () => {
    entered.resolve()
    return lookup.promise
  }
  let fetches = 0
  lab.relay.getRawPayload = async () => {
    fetches += 1
    return payload
  }
  const pending = lab.relay.refresh()
  await reach(entered, pending)

  lab.rebind()
  lookup.resolve(undefined)
  await assert.rejects(pending, { name: 'StaleRelayRefreshError' })
  assert.strictEqual(fetches, 0)
  assert.deepStrictEqual(lab.original.saved, [])
  assert.deepStrictEqual(lab.replacement.saved, [])
  assert.deepStrictEqual(lab.emitted, [])
  assert.deepStrictEqual(lab.reconciled, [])
}

;(async () => {
  const valid = await validate([
    {
      outpoint: { txid: output.txId, outIdx: output.outputIndex },
      sats: BigInt(output.satoshis),
      blockHeight: 42,
    },
  ])
  assert(valid)
  assert.strictEqual(valid.confirmed, true)
  assert.strictEqual(valid.utxo.privKey, privateKey)

  const wrongOutpoint = await validate([
    {
      outpoint: { txid: output.txId, outIdx: output.outputIndex + 1 },
      sats: BigInt(output.satoshis),
      blockHeight: 42,
    },
  ])
  assert.strictEqual(wrongOutpoint, null)

  const wrongAmount = await validate([
    {
      outpoint: { txid: output.txId, outIdx: output.outputIndex },
      sats: BigInt(output.satoshis + 1),
      blockHeight: 42,
    },
  ])
  assert.strictEqual(wrongAmount, null)

  await assert.rejects(validate([], '51'), /Unexpected received output script/)

  const mempool = await validate([
    {
      outpoint: { txid: output.txId, outIdx: output.outputIndex },
      sats: BigInt(output.satoshis),
      blockHeight: -1,
    },
  ])
  assert(mempool)
  assert.strictEqual(mempool.confirmed, false)

  console.log(
    'PASS: received outputs require exact Chronik script, outpoint and value',
  )
  validateStoredStampPositions()
  console.log('PASS: stored received stamp positions and historical fallback')

  const timeout = setTimeout(() => {
    console.error('Timed out waiting for a receipt context case')
    process.exitCode = 1
  }, 30_000)
  try {
    await validateRefreshRetryAfterCursorRebind()
    await validateOriginalSaveDrainsWithoutStaleSuccess()
    await validateRebindDuringReceiptLookupStopsPayloadFetch()
    console.log('PASS: receipt and refresh context changes stop stale effects')
  } finally {
    clearTimeout(timeout)
  }
})().catch(err => {
  console.error(err)
  process.exitCode = 1
})
