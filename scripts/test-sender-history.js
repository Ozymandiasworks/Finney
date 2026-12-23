const assert = require('node:assert/strict')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')
const ts = require('typescript')
const { PrivateKey, Script, Transaction } = require('bitcore-lib-xec')
const { PaidSendJournal } = require('../src-electron/paid-send-journal.cjs')

const root = path.resolve(__dirname, '..')
const chats = fs.readFileSync(path.join(root, 'src/stores/chats.ts'), 'utf8')

assert(
  chats.includes('this.chats[displayAddress] = chat') &&
    chats.includes('chat.messages.push(message)'),
  'Sender chat state is not created/populated for a new outbound conversation',
)
assert(
  chats.includes('senderDisplayAddress === displayAddress'),
  'Self-send guard is missing',
)

// Match the source-loading approach used by test-wallet-diagnostics.js.
process.env.NODE_PATH = [root, process.env.NODE_PATH]
  .filter(Boolean)
  .join(path.delimiter)
Module._initPaths()
require.extensions['.ts'] = (module, filename) => {
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2019,
      esModuleInterop: true,
    },
  }).outputText
  module._compile(compiled, filename)
}

const { RelayClient } = require('../src/cashweb/relay/index.ts')
const { MessageConstructor } = require('../src/cashweb/relay/constructors.ts')
const { Wallet } = require('../src/cashweb/wallet/index.ts')
const {
  LevelUtxoStore,
} = require('../src/cashweb/wallet/storage/level-storage.ts')
const {
  LevelMessageStore,
} = require('../src/cashweb/relay/storage/level-storage.ts')
const { defaultStampAmount } = require('../src/utils/constants.ts')

const inputSats = 1700
const stampSats = 546
const changeSats = 666
const feeSats = 488
const paymentId = 'a'.repeat(64)
const originalDigest = 'b'.repeat(64)
const text = 'Disposable linked paid reply'

function makeWallet(storage, network = 'testnet') {
  const wallet = new Wallet(storage, { networkName: network })
  wallet._identityPrivKey = new PrivateKey(undefined, network)
  const changeKey = new PrivateKey(undefined, network)
  wallet.changeKeys = [{ privKey: changeKey }]
  const output = {
    txId: paymentId,
    outputIndex: 0,
    address: wallet.displayAddress,
    satoshis: inputSats,
    privKey: wallet.identityPrivKey,
    type: 'p2pkh',
  }
  return { wallet, output, changeKey }
}

function checkOrdinaryChange(network, isStamp) {
  const candidates = new Map()
  const { wallet, output } = makeWallet(
    { getUtxoMap: () => candidates },
    network,
  )
  candidates.set(paymentId + '_0', output)
  const recipient = new PrivateKey(undefined, network).publicKey
  const [bundle] = wallet.withPlannedTransactionInputs(new Set(), () =>
    isStamp
      ? new MessageConstructor({
          networkName: network,
        }).constructStampTransactions(
          wallet,
          Buffer.alloc(32, 1),
          recipient,
          stampSats,
        )
      : wallet.constructTransactionSet({
          addressGenerator: () => () => recipient,
          amount: stampSats,
        }),
  )
  assert.deepEqual(
    bundle.transaction.outputs.map(item => item.satoshis),
    [stampSats],
  )
}

async function simulate(location, { mode, journaled = true, expected, trace }) {
  fs.mkdirSync(location)
  const messagePath = path.join(location, 'history')
  const store = new LevelMessageStore(messagePath)
  const walletStore = new LevelUtxoStore(path.join(location, 'wallet'))
  const { wallet, output, changeKey } = makeWallet(walletStore)
  const recipient = new PrivateKey(undefined, 'testnet').publicKey
  const address = recipient.toAddress('testnet').toCashAddress()
  const records = new Map()
  const privateState = {
    get: async key => structuredClone(records.get(key)),
    put: async (key, value) => {
      records.set(key, structuredClone(value))
    },
    batch: async writes => {
      for (const { key, value } of writes)
        records.set(key, structuredClone(value))
    },
  }
  let journal
  let quote
  let selectedTxid
  let checkedEnvelope
  let digest
  let sendError
  let replacementWrites = 0
  const calls = []
  const relay = new RelayClient('http://127.0.0.1:1', wallet, {
    getPubKey: () => recipient,
    messageStore: store,
    getPaidSendJournal: journaled
      ? owner => (journal ??= new PaidSendJournal(privateState, owner))
      : undefined,
  })
  relay.events.on('messageSent', message => {
    calls.push('sent')
    digest = message.index
  })
  relay.events.on('messageSendError', error => {
    sendError = error
  })

  // Stub only I/O. The wallet constructs and signs, the relay owns review and
  // retry, and the real journal and message store determine when history saves.
  wallet.chronikClient = {
    address: fundingAddress => {
      assert.equal(fundingAddress, output.address)
      return {
        utxos: async () => ({
          outputScript: Script.buildPublicKeyHashOut(wallet.myAddress).toHex(),
          utxos: [
            {
              outpoint: { txid: output.txId, outIdx: output.outputIndex },
              blockHeight: 100,
              sats: BigInt(inputSats + (mode === 'changed-input' ? 1 : 0)),
            },
          ],
        }),
      }
    },
    broadcastTxs: async transactions => {
      calls.push('submit')
      assert.equal(transactions.length, 1)
      const txn = new Transaction(transactions[0])
      assert.equal(txn.inputs.length, 1)
      assert.equal(txn.inputs[0].prevTxId.toString('hex'), output.txId)
      assert.equal(txn.inputs[0].outputIndex, output.outputIndex)
      assert.deepEqual(
        txn.outputs.map(item => item.satoshis).sort((a, b) => a - b),
        [stampSats, changeSats],
      )
      const change = txn.outputs.find(item => item.satoshis === changeSats)
      assert.equal(
        change.script.toHex(),
        Script.buildPublicKeyHashOut(changeKey.publicKey).toHex(),
      )
      assert.equal(quote.feeSats, inputSats - txn.outputAmount)
      assert.deepEqual(quote.transactionIds, [txn.txid])
      selectedTxid = txn.txid
      return { txids: [txn.txid] }
    },
  }
  relay.validateMessages = async (destination, envelope) => {
    calls.push('preflight')
    assert.equal(destination, address)
    checkedEnvelope = Buffer.from(envelope.serializeBinary())
    if (mode === 'preflight-reject')
      throw new Error('Fixture preflight rejection')
  }
  relay.pushMessages = async (destination, envelope) => {
    calls.push('deliver')
    assert.equal(destination, address)
    assert.deepEqual(Buffer.from(envelope.serializeBinary()), checkedEnvelope)
    if (
      mode === 'retry' &&
      calls.filter(call => call === 'deliver').length === 1
    ) {
      throw new Error('Fixture transient delivery failure')
    }
    if (mode === 'delivery-fails') throw { response: { status: 400 } }
    if (mode === 'switch-store') {
      relay.messageStore = {
        saveMessage: async () => {
          replacementWrites += 1
        },
      }
    }
  }
  const saveMessage = store.saveMessage.bind(store)
  store.saveMessage = async (message, options) => {
    assert.equal(Boolean(options?.sync), journaled)
    await saveMessage(message, options)
    calls.push('saved')
  }

  await walletStore.Open()
  try {
    await store.Open()
    try {
      assert(walletStore.putWithAdmission(output))
      await walletStore.flush()
      const result = await relay.sendMessage({
        address,
        text,
        replyDigest: originalDigest,
        stampAmount: defaultStampAmount,
        reviewPayment: async reviewed => {
          calls.push('review')
          quote = reviewed
          if (mode === 'switch-during-review')
            relay.setToken('replacement-owner')
          return mode !== 'cancel'
        },
      })
      assert.equal(result.status, expected)
      assert.deepEqual(calls, trace)
      assert.equal(quote.recipient, address)
      assert.equal(quote.stampSats, stampSats)
      assert.equal(quote.feeSats, feeSats)
      assert.equal(quote.stampSats + quote.feeSats, 1034)
      assert.equal(replacementWrites, 0)
      if (expected === 'confirmed') {
        assert.deepEqual(result.txids, [selectedTxid])
        assert.equal(walletStore.getById(paymentId + '_0'), undefined)
        if (journaled) assert.deepEqual(await journal.pendingOutpointIds(), [])
      }
      if (expected === 'delivery-pending') {
        assert.equal(sendError.deliveryPending, true)
        assert.deepEqual(await journal.pendingOutpointIds(), [paymentId + '_0'])
      }
    } finally {
      await store.Close()
    }
  } finally {
    await walletStore.Close()
  }

  const reopened = new LevelMessageStore(messagePath)
  await reopened.Open()
  try {
    const rows = []
    for await (const row of await reopened.getKeyBoundIterator()) rows.push(row)
    assert.equal(rows.length, expected === 'confirmed' ? 1 : 0)
    if (expected === 'confirmed') {
      assert.equal(rows[0].index, digest)
      assert.equal(rows[0].senderAddress, wallet.displayAddress)
      assert.equal(rows[0].copartyAddress, address)
      assert.equal(rows[0].stampValue, stampSats)
      assert.equal(rows[0].message.status, 'confirmed')
      assert.equal(rows[0].message.outbound, true)
      assert.deepEqual(rows[0].message.items, [
        { type: 'reply', payloadDigest: originalDigest },
        { type: 'text', text },
      ])
      assert.equal(rows[0].message.outpoints[0].txId, selectedTxid)
    }
  } finally {
    await reopened.Close()
  }
  console.log(
    `PASS: ${mode} (${journaled ? 'journaled' : 'direct'}) ${calls.join(
      ' → ',
    )}`,
  )
}

async function main() {
  checkOrdinaryChange('testnet', false)
  checkOrdinaryChange('livenet', true)
  console.log(
    'PASS: a regular testnet payment and a livenet stamp keep the existing change policy',
  )
  const cases = [
    {
      mode: 'retry',
      expected: 'confirmed',
      trace: [
        'review',
        'preflight',
        'submit',
        'deliver',
        'deliver',
        'saved',
        'sent',
      ],
    },
    {
      mode: 'direct',
      journaled: false,
      expected: 'confirmed',
      trace: ['review', 'preflight', 'submit', 'deliver', 'saved', 'sent'],
    },
    { mode: 'cancel', expected: 'canceled', trace: ['review'] },
    {
      mode: 'changed-input',
      expected: 'send-failed-before-payment',
      trace: ['review'],
    },
    {
      mode: 'preflight-reject',
      expected: 'send-failed-before-payment',
      trace: ['review', 'preflight'],
    },
    {
      mode: 'delivery-fails',
      expected: 'delivery-pending',
      trace: ['review', 'preflight', 'submit', 'deliver'],
    },
    {
      mode: 'switch-during-review',
      expected: 'owner-changed',
      trace: ['review'],
    },
    {
      mode: 'switch-store',
      expected: 'owner-changed',
      trace: ['review', 'preflight', 'submit', 'deliver'],
    },
  ]
  const folder = fs.mkdtempSync(
    path.join(os.tmpdir(), 'finney-sender-history-'),
  )
  try {
    for (const spec of cases) await simulate(path.join(folder, spec.mode), spec)
  } finally {
    fs.rmSync(folder, { recursive: true, force: true })
  }
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
