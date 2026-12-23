'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { PrivateKey, Transaction } = require('bitcore-lib-xec')

const [emitted, fixtureRoot] = process.argv.slice(2)
assert(path.isAbsolute(emitted) && path.isAbsolute(fixtureRoot))
const load = leaf => require(path.join(emitted, 'src/cashweb', leaf))
const connections = []
class FixtureSocket extends EventTarget {
  constructor() {
    super()
    connections.push(this)
  }
  close() { this.dispatchEvent(new Event('close')) }
  receive(bytes) {
    const event = new Event('message')
    event.data = bytes
    this.dispatchEvent(event)
  }
}

const socketModule = require.resolve('isomorphic-ws')
const originalSocket = require(socketModule)
require.cache[socketModule].exports = FixtureSocket
let RelayClient
try {
  ;({ RelayClient } = load('relay'))
} finally {
  require.cache[socketModule].exports = originalSocket
}
const { Wallet } = load('wallet')
const { LevelUtxoStore } = load('wallet/storage/level-storage')
const { LevelMessageStore } = load('relay/storage/level-storage')
const { Message } = load('relay/relay_pb')
const privateKey = new PrivateKey(undefined, 'testnet')
const recipient = new PrivateKey(undefined, 'testnet').toPublicKey()
const address = privateKey.toAddress('testnet').toCashAddress()
const outpoint = () => ({
  txId: 'a'.repeat(64), outputIndex: 0, address, privKey: privateKey,
  satoshis: 25_000, type: 'p2pkh',
})
const id = outpoint().txId + '_0'
const tick = () => new Promise(resolve => setImmediate(resolve))
function deferred() {
  let resolve, reject
  const promise = new Promise((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

async function forwardingOwnership() {
  const claimed = deferred()
  const admission = deferred()
  const selected = outpoint()
  const calls = { broadcast: 0, released: 0, removed: 0 }
  let authorized = true
  const storage = {
    getById: () => selected,
    claimForwardingInputs: async (ids, current) => {
      assert.deepEqual(ids, [id])
      assert(current())
      claimed.resolve(current)
      return admission.promise
    },
    deleteByIdWithReceipt: () => {
      calls.removed += 1
      return { settlement: Promise.resolve(), projectionFailed: false }
    },
  }
  const wallet = new Wallet(storage, { networkName: 'testnet' })
  wallet.chronikClient = {
    broadcastTx: async raw => {
      calls.broadcast += 1
      return { txid: new Transaction(raw).txid }
    },
  }
  const operation = wallet.forwardUTXOsToPubkey({
    utxos: [selected],
    pubkey: recipient,
    assertAuthorization: () => assert(authorized, 'Retired forwarding authorization'),
  })
  const refused = assert.rejects(operation, /Retired forwarding authorization/)
  const claimIsCurrent = await claimed.promise
  authorized = false
  assert.equal(claimIsCurrent(), false)
  admission.resolve({
    isCurrent: () => true,
    release: async () => { calls.released += 1 },
  })
  await refused
  assert.deepEqual(calls, { broadcast: 0, released: 1, removed: 0 })
}

async function walletRefreshOwnership() {
  const oldResult = deferred()
  let queries = 0
  const removed = []
  const selected = outpoint()
  const storage = {
    getById: () => selected,
    getUtxoMap: () => new Map([[id, selected]]),
    deleteById: key => removed.push(key),
  }
  const wallet = new Wallet(storage, { networkName: 'testnet' })
  wallet.chronikClient = { address: () => ({ utxos: () => {
    queries += 1
    return oldResult.promise
  } }) }
  const oldRefresh = wallet.updateAllOutpoints()
  assert.equal(queries, 1)
  wallet.setChronik({ chronikClient: { address: () => ({ utxos: async () => ({
    utxos: [{ outpoint: { txid: selected.txId, outIdx: 0 } }],
  }) }) }, chronikWs: undefined })
  await wallet.updateAllOutpoints()
  oldResult.resolve({ utxos: [] })
  await oldRefresh
  assert.deepEqual(removed, [])
}

function makeRelay(messageStore) {
  const wallet = new Wallet({}, { networkName: 'testnet' })
  wallet._identityPrivKey = privateKey
  const relay = new RelayClient('http://127.0.0.1:1', wallet, {
    getPubKey: () => null, messageStore, networkName: 'testnet',
  })
  relay.setToken('fixture-owner')
  return relay
}

async function relayAuthorizationOwnership() {
  const stored = deferred()
  let forwarded = 0
  let deleted = 0
  const relay = makeRelay({
    getMessage: () => stored.promise,
    deleteMessage: async () => { deleted += 1 },
  })
  relay.wallet.forwardUTXOsToPubkey = async () => { forwarded += 1 }
  const deletion = relay.deleteMessage('f'.repeat(64))
  const refused = assert.rejects(deletion, /Message deletion context changed/)
  relay.setToken('fixture-replacement')
  stored.resolve({ message: { outpoints: [outpoint()] } })
  await refused
  assert.equal(forwarded, 0)
  assert.equal(deleted, 0)
}

async function relaySocketOwnership() {
  const wire = new Message()
  wire.setReceivedTime(1)
  const bytes = wire.serializeBinary()
  const relay = makeRelay({})
  const events = []
  const operations = []
  relay.events.on('receivedMessages', messages => events.push(...messages))
  relay.receiveAndSaveMessage = (_message, context) => {
    const gate = deferred()
    operations.push({ current: context.isCurrent, gate })
    return gate.promise
  }
  relay.refreshMailbox = async () => []
  try {
    relay.setUpWebsocket(address)
    connections[0].receive(bytes)
    relay.setUpWebsocket(address)
    connections[0].receive(bytes)
    assert.equal(operations.length, 1)
    assert(operations[0].current())
    operations[0].gate.resolve('first socket already admitted')
    await tick()
    assert.deepEqual(events, ['first socket already admitted'])

    connections[1].receive(bytes)
    assert.equal(operations.length, 2)
    relay.setToken('fixture-replacement')
    assert.equal(operations[1].current(), false)
    operations[1].gate.resolve('retired authorization')
    await tick()
    assert.deepEqual(events, ['first socket already admitted'])
  } finally {
    relay.closeWebsocket()
  }
}

async function relayCursorCompatibility() {
  const store = new LevelMessageStore(path.join(fixtureRoot, 'relay'))
  const scope = 'b'.repeat(64)
  let current = true
  const owns = () => current
  await store.Open()
  try {
    assert.equal(await store.mostRecentMessageTime(99), 99)
    assert.equal(await store.scopedMessageTime(scope, owns), 0)
    assert.equal(await store.scopedMessageTime(scope, owns, 12), 12)
    assert.equal(await store.scopedMessageTime(scope, owns, 4), 12)
    current = false
    await assert.rejects(store.scopedMessageTime(scope, owns, 42), /context changed/)
    assert.equal(await store.scopedMessageTime(scope, () => true), 12)
    assert.equal(await store.mostRecentMessageTime(), 99)
    for await (const item of await store.getKeyBoundIterator()) {
      assert.fail('A cursor must not be emitted as a message: ' + typeof item)
    }
  } finally {
    await store.Close()
  }
}

async function paidSendStorageCompatibility() {
  const directory = path.join(fixtureRoot, 'wallet')
  let store = new LevelUtxoStore(directory)
  const owner = 'c'.repeat(64)
  const original = outpoint()
  await store.Open()
  try {
    assert.deepEqual(store.putWithAdmission(original), { id, satoshis: original.satoshis })
    await store.flush()
    assert.equal(await store.reservePaidSendInputs(owner, [original], () => true), true)
    assert.deepEqual(store.getSpendableUtxos(), [])
    assert.equal(store.putWithAdmission({ ...outpoint(), satoshis: 50_000 }), undefined)
  } finally {
    await store.Close()
  }

  store = new LevelUtxoStore(directory)
  await store.Open()
  try {
    await store.loadData()
    assert.equal(store.getById(id).paidSendReservation, owner)
    assert.deepEqual(store.getSpendableUtxos(), [])
    await assert.rejects(
      store.releaseUnsubmittedPaidSendInputs(owner, [id], () => false),
      /release context changed/,
    )
    await store.releaseUnsubmittedPaidSendInputs(owner, [id], () => true)
    assert.equal(store.getSpendableUtxos().length, 1)
  } finally {
    await store.Close()
  }
}

async function main() {
  await fs.mkdir(fixtureRoot)
  const cases = [
    forwardingOwnership, walletRefreshOwnership, relayAuthorizationOwnership,
    relaySocketOwnership, relayCursorCompatibility, paidSendStorageCompatibility,
  ]
  const results = []
  for (const check of cases) {
    await check()
    results.push({ name: check.name, status: 'passed' })
  }
  console.log(JSON.stringify({ fixture: 'v0.60 ownership and compatibility', results }, null, 2))
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
