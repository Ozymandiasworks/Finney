'use strict'
// Usage: node scripts/test-wallet-validation-alignment.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

const source = path.resolve(__dirname, '../src/cashweb/wallet/helpers.ts')
const walletSource = path.resolve(__dirname, '../src/cashweb/wallet/index.ts')
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const rows = []
function check(name, operation) {
  try { operation(); rows.push({ name, passed: true }) }
  catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
}

async function main() {
  const before = hash(source), walletBefore = hash(walletSource)
  const { selectUnspentUtxoIds } = await import(pathToFileURL(source).href)
  const a = Object.freeze({ txId: 'a'.repeat(64), outputIndex: 0 })
  const b = Object.freeze({ txId: 'b'.repeat(64), outputIndex: 7 })
  const c = Object.freeze({ txId: 'c'.repeat(64), outputIndex: 23 })
  const aId = a.txId + '_0', bId = b.txId + '_7', cId = c.txId + '_23'
  const requestedIds = Object.freeze([aId, bId, cId])
  const stored = map => requestedIds.flatMap(id => map.has(id) ? [map.get(id)] : [])
  const invalidResults = { name: 'Error', message: 'Invalid UTXO validation results' }

  check('missing first, middle or last stored entry never selects its requested ID', () => {
    for (const [entries, expected] of [
      [[[bId, b], [cId, c]], [bId, cId]],
      [[[aId, a], [cId, c]], [aId, cId]],
      [[[aId, a], [bId, b]], [aId, bId]],
    ]) {
      const filtered = stored(new Map(entries))
      assert.deepEqual(selectUnspentUtxoIds(filtered, [true, true]), expected)
    }
  })

  check('true and false results select only their corresponding filtered stored outputs', () => {
    const filtered = stored(new Map([[bId, b], [cId, c]]))
    assert.deepEqual(selectUnspentUtxoIds(filtered, [false, true]), [cId])
    assert.deepEqual(selectUnspentUtxoIds(filtered, [true, false]), [bId])
    assert.deepEqual(selectUnspentUtxoIds(filtered, [false, false]), [])
  })

  check('all missing and initially empty inputs produce no selection', () => {
    assert.deepEqual(selectUnspentUtxoIds(stored(new Map()), []), [])
    assert.deepEqual(selectUnspentUtxoIds([], []), [])
  })

  check('index zero, original ID format, order and duplicate occurrences are preserved', () => {
    const input = Object.freeze([c, a, b, a, a])
    const flags = Object.freeze([true, true, false, true, false])
    assert.deepEqual(selectUnspentUtxoIds(input, flags), [cId, aId, aId])
    assert.deepEqual(selectUnspentUtxoIds([b, b], [true, true]), [bId, bId])
  })

  check('invalid result shapes refuse before reading IDs or returning any selection', () => {
    let idReads = 0
    const unread = Object.freeze({
      get txId() { idReads++; throw new Error('PUBLIC_SYNTHETIC_ID_READ') },
      outputIndex: 0,
    })
    for (const flags of [[], [true, false], [undefined], [null], [0], [1], ['true'],
      [{}], [new Boolean(true)], new Array(1), null, {}, new Uint8Array([1])]) {
      assert.throws(() => selectUnspentUtxoIds([unread], flags), invalidResults)
    }
    assert.throws(() => selectUnspentUtxoIds([unread, unread], [true, undefined]), invalidResults)
    for (const input of [null, undefined, {}, { length: 0 }]) {
      assert.throws(() => selectUnspentUtxoIds(input, []), invalidResults)
    }
    assert.equal(idReads, 0)
  })

  check('a late missing selected ID prevents the caller from applying a partial selection', () => {
    for (const invalid of [{ txId: b.txId }, { outputIndex: 0 }, {}]) {
      const effects = []
      assert.throws(() => {
        selectUnspentUtxoIds([a, invalid], [true, true]).forEach(id => effects.push(id))
      }, { name: 'Error', message: 'Missing values' })
      assert.deepEqual(effects, [])
    }
  })

  check('frozen inputs remain unchanged and private extras are neither accessed nor serialized', () => {
    let privateReads = 0, serialized = 0
    const marker = 'PUBLIC_SYNTHETIC_PRIVATE_FIELD_LABEL'
    const input = Object.freeze({
      txId: a.txId, outputIndex: 0,
      get privKey() { privateReads++; throw new Error(marker) },
      toJSON() { serialized++; throw new Error(marker) },
    })
    const inputs = Object.freeze([input]), flags = Object.freeze([true])
    const selected = selectUnspentUtxoIds(inputs, flags)
    assert.deepEqual(selected, [aId])
    assert(Object.isFrozen(selected))
    assert.strictEqual(inputs[0], input)
    assert.deepEqual(flags, [true])
    for (const invalidFlags of [[marker], []]) {
      assert.throws(() => selectUnspentUtxoIds(inputs, invalidFlags), invalidResults)
    }
    assert.throws(() => selectUnspentUtxoIds([Object.freeze({
      outputIndex: 0, get privKey() { privateReads++; throw new Error(marker) },
      toJSON() { serialized++; throw new Error(marker) },
    })], [true]), { name: 'Error', message: 'Missing values' })
    assert.equal(privateReads, 0)
    assert.equal(serialized, 0)
  })

  assert.equal(hash(source), before)
  assert.equal(hash(walletSource), walletBefore)
  const failed = rows.filter(row => !row.passed).length
  console.log(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: before },
    walletSource: { path: walletSource, sha256: walletBefore, executed: false },
    tests: rows.length, passed: rows.length - failed, failed, skipped: 0, rows,
    limits: 'Actual helpers.ts native TypeScript import; public in-memory fixtures only. Wallet callsite inspected separately, not executed. No baseline run, compiler/typecheck/build, real storage, Chronik, wallet activation, transaction, signing, network, app, GUI or VM. No claim of whole-wallet atomicity or thread safety.' }, null, 2))
  process.exitCode = failed ? 1 : 0
}

main().catch(error => {
  console.error(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: hash(source) }, loadOrHarnessFailure: String(error.stack || error) }))
  process.exitCode = 1
})
