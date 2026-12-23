'use strict'
// Usage: node scripts/test-wallet-outpoint-id.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

const source = path.resolve(__dirname, '../src/cashweb/wallet/helpers.ts')
const hash = () => crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex')
const rows = []
function check(name, operation) {
  try { operation(); rows.push({ name, passed: true }) }
  catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
}

async function main() {
  const before = hash()
  const { calcUtxoId, stampPrice } = await import(pathToFileURL(source).href)
  const txId = 'a'.repeat(64), otherTxId = 'b'.repeat(64)

  check('valid output index zero and ordinary indices retain the exact ID format', () => {
    assert.equal(calcUtxoId({ txId, outputIndex: 0 }), txId + '_0')
    assert.equal(calcUtxoId({ txId, outputIndex: 23 }), txId + '_23')
    assert.equal(calcUtxoId({ txId: otherTxId, outputIndex: 7 }), otherTxId + '_7')
  })

  check('omitted transaction ID, output index or both refuse with the fixed error', () => {
    for (const input of [{}, { txId }, { outputIndex: 0 }]) {
      assert.throws(() => calcUtxoId(input), { name: 'Error', message: 'Missing values' })
    }
  })

  check('explicit undefined fields refuse while output index zero remains valid', () => {
    for (const input of [{ txId: undefined, outputIndex: 0 },
      { txId, outputIndex: undefined }, { txId: undefined, outputIndex: undefined }]) {
      assert.throws(() => calcUtxoId(input), { name: 'Error', message: 'Missing values' })
    }
    assert.equal(calcUtxoId({ txId, outputIndex: 0 }), txId + '_0')
  })

  check('malformed inputs do not serialize public synthetic extras or invoke extra getters', () => {
    let serialized = 0, accessed = 0
    const marker = 'PUBLIC_SYNTHETIC_PRIVATE_FIELD_LABEL'
    for (const base of [{ txId }, { outputIndex: 0 }, {}]) {
      const input = { ...base, extra: marker, toJSON() { serialized++; throw new Error(marker) } }
      Object.defineProperty(input, 'privKey', {
        enumerable: true, get() { accessed++; throw new Error(marker) },
      })
      assert.throws(() => calcUtxoId(input), error => {
        assert.equal(error.message, 'Missing values')
        assert(!error.message.includes(marker))
        return true
      })
    }
    assert.equal(serialized, 0); assert.equal(accessed, 0)
  })

  check('stampPrice still sums only stamp entries and returns zero for an empty list', () => {
    assert.equal(stampPrice([]), 0)
    const input = Object.freeze([Object.freeze({ type: 'stamp', satoshis: 125 }),
      Object.freeze({ type: 'ordinary', satoshis: 9000 }),
      Object.freeze({ type: 'stamp', satoshis: 75 })])
    assert.equal(stampPrice(input), 200)
    assert.equal(stampPrice([{ type: 'ordinary', satoshis: 9000 }]), 0)
  })

  assert.equal(hash(), before)
  const failed = rows.filter(row => !row.passed).length
  console.log(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: before }, tests: rows.length,
    passed: rows.length - failed, failed, skipped: 0, rows,
    limits: 'Actual helpers.ts imported by native TypeScript loading. Public in-memory fixtures only; no baseline execution, compiler/typecheck/build, schema/range/null validation, wallet activation, signing, network, app, GUI or VM.' }, null, 2))
  process.exitCode = failed ? 1 : 0
}

main().catch(error => {
  console.error(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: hash() }, loadOrHarnessFailure: String(error.stack || error) }))
  process.exitCode = 1
})
