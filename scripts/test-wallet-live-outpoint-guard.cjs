'use strict'
// Usage: node scripts/test-wallet-live-outpoint-guard.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

const source = path.resolve(__dirname, '../src/cashweb/wallet/helpers.ts')
const walletSource = path.resolve(__dirname, '../src/cashweb/wallet/index.ts')
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const rows = []
async function check(name, operation) {
  try { await operation(); rows.push({ name, passed: true }) }
  catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
}

async function main() {
  const before = hash(source), walletBefore = hash(walletSource)
  const { parseLiveUtxoIds } = await import(pathToFileURL(source).href)
  const txid = 'a'.repeat(64), other = '0123456789abcdef'.repeat(4)
  const entry = (id = txid, index = 0) => ({ outpoint: { txid: id, outIdx: index } })
  const response = (...utxos) => ({ utxos })
  const invalid = { name: 'Error', message: 'Invalid live UTXO response' }
  const refuse = value => assert.throws(() => parseLiveUtxoIds(value), invalid)

  await check('canonical primitive IDs, zero and uint32 maximum accept legitimate SDK extras', () => {
    const value = { outputScript: 'PUBLIC_SCRIPT', utxos: [
      { ...entry(), blockHeight: -1, isCoinbase: false, sats: 1n },
      entry(other, 4294967295),
    ] }
    assert.deepEqual(parseLiveUtxoIds(value), [txid + '_0', other + '_4294967295'])
  })

  await check('order, duplicates and legitimate empty responses return fresh frozen arrays', () => {
    const value = response(entry(other, 7), entry(), entry(other, 7))
    assert.deepEqual(parseLiveUtxoIds(value), [other + '_7', txid + '_0', other + '_7'])
    const first = parseLiveUtxoIds({ utxos: [] }), second = parseLiveUtxoIds({ utxos: [] })
    assert.deepEqual(first, [])
    assert.deepEqual(second, [])
    assert.notStrictEqual(first, second)
    assert.notStrictEqual(parseLiveUtxoIds(value), parseLiveUtxoIds(value))
    assert(Object.isFrozen(first))
  })

  await check('missing or invalid response/list types and inherited lists refuse', () => {
    for (const value of [undefined, null, 0, true, 'PUBLIC', [], () => {}, {},
      { utxos: undefined }, { utxos: null }, { utxos: {} }, { utxos: 'PUBLIC' },
      { utxos: new Uint8Array(0) }, { utxos: { length: 0 } },
      Object.create({ utxos: [] })]) refuse(value)
  })

  await check('holes, inherited entries and malformed entry/outpoint shapes refuse', () => {
    const inheritedList = new Array(1)
    Object.setPrototypeOf(inheritedList, { 0: entry() })
    for (const value of [{ utxos: new Array(1) }, { utxos: [entry(), , entry()] },
      { utxos: inheritedList }]) refuse(value)
    for (const value of [null, undefined, 0, true, 'PUBLIC', [], () => {}, {},
      Object.create({ outpoint: entry().outpoint }),
      { outpoint: null }, { outpoint: undefined }, { outpoint: 'PUBLIC' },
      { outpoint: 0 }, { outpoint: [] }, { outpoint: () => {} }, { outpoint: {} }]) {
      refuse(response(value))
    }
  })

  await check('transaction IDs require own primitive lowercase 64-hex data without coercion', () => {
    let coercions = 0
    const coercible = { toString() { coercions++; return txid } }
    for (const id of [undefined, null, true, 1, 1n, Symbol('PUBLIC'), [],
      coercible, new String(txid), '', 'a'.repeat(63), 'a'.repeat(65),
      'A'.repeat(64), 'g'.repeat(64), txid + '\n', txid + '\r\n', ' ' + txid]) {
      refuse(response({ outpoint: { txid: id, outIdx: 0 } }))
    }
    refuse(response({ outpoint: { outIdx: 0 } }))
    const inherited = Object.create({ txid })
    inherited.outIdx = 0
    refuse(response({ outpoint: inherited }))
    assert.equal(coercions, 0)
  })

  await check('indices require own primitive finite uint32 integers without coercion', () => {
    let coercions = 0
    const coercible = { valueOf() { coercions++; return 0 } }
    for (const index of [undefined, null, false, true, '0', 0n, Symbol('PUBLIC'),
      [], {}, coercible, new Number(0), NaN, Infinity, -Infinity, -1, 0.5,
      4294967296, Number.MAX_SAFE_INTEGER]) {
      refuse(response({ outpoint: { txid, outIdx: index } }))
    }
    refuse(response({ outpoint: { txid } }))
    const inherited = Object.create({ outIdx: 0 })
    inherited.txid = txid
    refuse(response({ outpoint: inherited }))
    assert.equal(coercions, 0)
  })

  await check('getters at each required boundary refuse without invoking their side effects', () => {
    let reads = 0
    const accessor = (object, key) => Object.defineProperty(object, key, {
      enumerable: true, get() { reads++; throw new Error('PUBLIC_GETTER_PAYLOAD') },
    })
    refuse(accessor({}, 'utxos'))
    refuse({ utxos: accessor(new Array(1), '0') })
    refuse(response(accessor({}, 'outpoint')))
    refuse(response({ outpoint: accessor({ outIdx: 0 }, 'txid') }))
    refuse(response({ outpoint: accessor({ txid }, 'outIdx') }))
    const inherited = Object.create(accessor({}, 'txid'))
    inherited.outIdx = 0
    refuse(response({ outpoint: inherited }))
    assert.equal(reads, 0)
  })

  await check('a late invalid item never returns a partial selection or includes payload data', () => {
    const effects = []
    const marker = 'PUBLIC_SYNTHETIC_INVALID_TXID'
    assert.throws(() => {
      parseLiveUtxoIds(response(entry(), entry(marker, 4))).forEach(id => effects.push(id))
    }, error => {
      assert.equal(error.message, invalid.message)
      assert(!error.message.includes(marker))
      return true
    })
    assert.deepEqual(effects, [])
  })

  await check('frozen inputs remain unchanged and unrelated private extras are ignored', () => {
    let privateReads = 0, serialized = 0
    const decorate = value => {
      Object.defineProperty(value, 'privKey', {
        enumerable: true, get() { privateReads++; throw new Error('PUBLIC_PRIVATE_FIELD_LABEL') },
      })
      Object.defineProperty(value, 'toJSON', {
        value() { serialized++; throw new Error('PUBLIC_SERIALIZER_LABEL') },
      })
      return Object.freeze(value)
    }
    const outpoint = decorate({ txid, outIdx: 0 })
    const item = decorate({ outpoint })
    const list = decorate([item])
    const value = decorate({ utxos: list })
    const ids = parseLiveUtxoIds(value)
    assert.deepEqual(ids, [txid + '_0'])
    assert(Object.isFrozen(ids))
    assert.throws(() => ids.push('PUBLIC_EXTRA'), TypeError)
    assert.strictEqual(value.utxos, list)
    assert.strictEqual(list[0], item)
    assert.strictEqual(item.outpoint, outpoint)
    assert.equal(outpoint.txid, txid)
    assert.equal(outpoint.outIdx, 0)
    const malformed = decorate({ outpoint: decorate({ outIdx: 0 }) })
    refuse(response(malformed))
    assert.equal(privateReads, 0)
    assert.equal(serialized, 0)
  })

  await check('test-double model collects every address before effects and aborts a later malformed response', async () => {
    async function model(addresses, fetchResponse, effects) {
      const current = new Map()
      for (const address of addresses) {
        const value = await fetchResponse(address)
        current.set(address, new Set(parseLiveUtxoIds(value)))
      }
      for (const address of addresses) effects.push([address, [...current.get(address)]])
    }
    const calls = [], effects = []
    await assert.rejects(model(['PUBLIC_A', 'PUBLIC_B'], async address => {
      assert.equal(effects.length, 0)
      calls.push(address)
      return address === 'PUBLIC_A' ? response(entry()) : response({ outpoint: {} })
    }, effects), invalid)
    assert.deepEqual(calls, ['PUBLIC_A', 'PUBLIC_B'])
    assert.deepEqual(effects, [])
    const positiveCalls = [], positiveEffects = []
    await model(['PUBLIC_A', 'PUBLIC_B'], async address => {
      assert.equal(positiveEffects.length, 0)
      positiveCalls.push(address)
      return address === 'PUBLIC_A' ? response(entry()) : response()
    }, positiveEffects)
    assert.deepEqual(positiveCalls, ['PUBLIC_A', 'PUBLIC_B'])
    assert.deepEqual(positiveEffects, [['PUBLIC_A', [txid + '_0']], ['PUBLIC_B', []]])
  })

  assert.equal(hash(source), before)
  assert.equal(hash(walletSource), walletBefore)
  const failed = rows.filter(row => !row.passed).length
  console.log(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: before },
    walletSource: { path: walletSource, sha256: walletBefore, executed: false },
    tests: rows.length, passed: rows.length - failed, failed, skipped: 0, rows,
    limits: 'Actual helpers.ts native TypeScript import. Public in-memory fixtures only. All-address sequencing case is a test double, not Wallet execution. Wallet integration inspected statically. No baseline run, compiler/typecheck/build, actual storage/Chronik/network/wallet/signing/transactions/app/GUI/VM. No Proxy containment, concurrency, atomicity, future SDK compatibility or installed 4.3.0 attestation.' }, null, 2))
  process.exitCode = failed ? 1 : 0
}

main().catch(error => {
  console.error(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: hash(source) }, loadOrHarnessFailure: String(error.stack || error) }))
  process.exitCode = 1
})
