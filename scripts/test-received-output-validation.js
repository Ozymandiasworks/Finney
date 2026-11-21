const assert = require('assert')
const fs = require('fs')
const Module = require('module')
const path = require('path')
const ts = require('typescript')
const { PrivateKey, PublicKey, crypto } = require('bitcore-lib-xec')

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
const privateKey = new PrivateKey()
const output = {
  type: 'stamp',
  address: privateKey.toAddress().toCashAddress(),
  satoshis: 546,
  txId: '00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff',
  outputIndex: 1,
  privKey: privateKey,
}

function clientFor(utxos) {
  return {
    wallet: {
      chronikClient: {
        address(address) {
          assert.strictEqual(address, output.address)
          return {
            async utxos() {
              return { utxos }
            },
          }
        },
      },
    },
  }
}

async function validate(utxos) {
  return RelayClient.prototype.validateReceivedOutput.call(
    clientFor(utxos),
    output,
  )
}

function validateStoredStampPositions() {
  const networkName = 'testnet'
  const identityPrivKey = new PrivateKey('01'.repeat(32), networkName)
  const relay = new RelayClient(
    'https://finney.invalid',
    { identityPrivKey },
    { networkName, getPubKey: () => null, messageStore: {} },
  )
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

  const mempool = await validate([
    {
      outpoint: { txid: output.txId, outIdx: output.outputIndex },
      sats: BigInt(output.satoshis),
      blockHeight: -1,
    },
  ])
  assert(mempool)
  assert.strictEqual(mempool.confirmed, false)

  console.log('PASS: received outputs require exact Chronik outpoint and value')
  validateStoredStampPositions()
  console.log('PASS: stored received stamp positions and historical fallback')
})().catch(err => {
  console.error(err)
  process.exitCode = 1
})
