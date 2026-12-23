'use strict'
// Usage: node scripts/test-wallet-outpoint-iterator.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

const source = path.resolve(__dirname, '../src/cashweb/wallet/storage/outpoint-iterator.ts')
const storeSource = path.resolve(__dirname, '../src/cashweb/wallet/storage/level-storage.ts')
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const tick = () => new Promise(resolve => setImmediate(resolve))
const rows = []
async function check(name, operation) {
  let timer
  try {
    await Promise.race([operation(), new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Public callback-double test timed out')), 4000)
    })])
    rows.push({ name, passed: true })
  } catch (error) { rows.push({ name, passed: false, error: String(error.stack || error) }) }
  finally { clearTimeout(timer) }
}
const encoded = value => ({ key: 'PUBLIC_KEY', value: JSON.stringify(value) })
const payload = 'PUBLIC_SYNTHETIC_PRIVATE_RECORD_LABEL'
function database(records, options = {}) {
  const counts = { acquired: 0, reads: 0, ends: 0, closes: 0 }
  let index = 0, pendingEnd, pendingRead
  const dispatch = callback => options.sync ? callback() : queueMicrotask(callback)
  const cursor = {
    next(callback) {
      counts.reads++
      if (options.throwRead) throw new Error(payload)
      const row = records[index++] || {}
      const invoke = () => callback(row.error, row.key, row.value)
      if (options.delayRead) pendingRead = invoke
      else dispatch(invoke)
    },
    end(callback) {
      counts.ends++
      if (options.throwEnd) throw new Error(payload)
      if (options.delayEnd) pendingEnd = callback
      else dispatch(() => callback(options.endError))
    },
  }
  const db = {
    iterator(settings) {
      assert.deepEqual(settings, {})
      counts.acquired++
      if (options.throwOpen) throw new Error(payload)
      return cursor
    },
    close() { counts.closes++ },
  }
  return {
    db, counts,
    releaseRead() { assert(pendingRead); const invoke = pendingRead; pendingRead = undefined; invoke() },
    releaseEnd(error) { assert(pendingEnd); const callback = pendingEnd; pendingEnd = undefined; callback(error) },
  }
}
function safeFailure(error, message, cleanup = false) {
  assert.equal(error.message, message)
  assert.equal(error.cause, undefined)
  assert(!String(error.stack).includes(payload))
  assert(!JSON.stringify(error).includes(payload))
  if (cleanup) assert.equal(error.cleanupError.message, 'Unable to end outpoint iterator')
  else assert.equal(error.cleanupError, undefined)
  return true
}
async function rejection(promise, message, cleanup = false) {
  let received
  await assert.rejects(promise, error => {
    received = error
    return safeFailure(error, message, cleanup)
  })
  return received
}

async function main() {
  const before = hash(source), storeBefore = hash(storeSource)
  const { OutpointIterator } = await import(pathToFileURL(source).href)

  await check('ordinary and frozen scans preserve truthiness filtering and record order', async () => {
    const objects = [{ id: 'A', frozen: true }, { id: 'B', frozen: false },
      { id: 'C', frozen: 'yes' }, { id: 'D' }]
    for (const [onlyFrozen, expected] of [[false, ['B', 'D']], [true, ['A', 'C']]]) {
      const fixture = database(objects.map(encoded))
      const values = []
      for await (const value of new OutpointIterator(fixture.db, onlyFrozen)) values.push(value.id)
      assert.deepEqual(values, expected)
      assert.deepEqual(fixture.counts, { acquired: 1, reads: 5, ends: 1, closes: 0 })
    }
  })

  await check('direct next and repeated asyncIterator calls reuse one lazy cursor', async () => {
    const fixture = database([encoded({ id: 'A' }), encoded({ id: 'B' })])
    const iterator = new OutpointIterator(fixture.db)
    assert.strictEqual(iterator[Symbol.asyncIterator](), iterator)
    assert.strictEqual(iterator[Symbol.asyncIterator](), iterator)
    assert.equal(fixture.counts.acquired, 0)
    assert.deepEqual(await iterator.next(), { done: false, value: { id: 'A' } })
    assert.strictEqual(iterator[Symbol.asyncIterator](), iterator)
    assert.deepEqual(await iterator.next(), { done: false, value: { id: 'B' } })
    await iterator.return()
    assert.equal(fixture.counts.acquired, 1)
    assert.equal(fixture.counts.ends, 1)
    assert.equal(fixture.counts.closes, 0)
  })

  await check('EOF remains pending until the owned delayed end callback confirms closure', async () => {
    const fixture = database([], { delayEnd: true })
    const iterator = new OutpointIterator(fixture.db)
    let settled = false
    const pending = iterator.next()
    pending.then(() => { settled = true }, () => { settled = true })
    await tick()
    assert.equal(fixture.counts.ends, 1)
    assert.equal(settled, false)
    await assert.rejects(iterator.next(), { message: 'Outpoint iterator operation already pending' })
    await assert.rejects(iterator.return(), { message: 'Outpoint iterator operation already pending' })
    fixture.releaseEnd()
    assert.deepEqual(await pending, { done: true, value: undefined })
    assert.equal(fixture.counts.closes, 0)
  })

  await check('callback read error rejects after cleanup without falling through to supplied data', async () => {
    const fixture = database([{ error: new Error(payload), ...encoded({ id: 'MUST_NOT_YIELD' }) }],
      { delayEnd: true })
    const iterator = new OutpointIterator(fixture.db)
    let settled = false
    const pending = iterator.next()
    pending.then(() => { settled = true }, () => { settled = true })
    await tick()
    assert.equal(settled, false)
    assert.equal(fixture.counts.ends, 1)
    fixture.releaseEnd()
    const error = await rejection(pending, 'Unable to read outpoint iterator')
    await assert.rejects(iterator.next(), received => received === error)
    await assert.rejects(iterator.return(), received => received === error)
    assert.deepEqual(fixture.counts, { acquired: 1, reads: 1, ends: 1, closes: 0 })
  })

  await check('asynchronous malformed JSON and null primitive or array records reject safely', async () => {
    for (const value of ['{"' + payload, 'null', 'false', '0', '"PUBLIC_TEXT"', '[]', undefined]) {
      const fixture = database([{ key: 'PUBLIC_KEY', value }])
      const iterator = new OutpointIterator(fixture.db)
      const error = await rejection(iterator.next(), 'Invalid stored outpoint')
      await assert.rejects(iterator.next(), received => received === error)
      assert.deepEqual(fixture.counts, { acquired: 1, reads: 1, ends: 1, closes: 0 })
    }
  })

  await check('early for-await break awaits cursor end and leaves the shared database open', async () => {
    const fixture = database([encoded({ id: 'A' }), encoded({ id: 'B' })], { delayEnd: true })
    let settled = false
    const loop = (async () => {
      for await (const value of new OutpointIterator(fixture.db)) {
        assert.equal(value.id, 'A')
        break
      }
    })()
    loop.then(() => { settled = true }, () => { settled = true })
    await tick()
    assert.equal(settled, false)
    assert.deepEqual(fixture.counts, { acquired: 1, reads: 1, ends: 1, closes: 0 })
    fixture.releaseEnd()
    await loop
    assert.equal(fixture.counts.closes, 0)
  })

  await check('end failures remain terminal and combined cleanup errors preserve the primary failure', async () => {
    for (const spec of [
      { records: [], primary: 'Unable to end outpoint iterator' },
      { records: [{ error: new Error(payload) }], primary: 'Unable to read outpoint iterator', cleanup: true },
      { records: [{ key: 'PUBLIC_KEY', value: '{' + payload }], primary: 'Invalid stored outpoint', cleanup: true },
    ]) {
      const fixture = database(spec.records, { endError: new Error(payload) })
      const iterator = new OutpointIterator(fixture.db)
      const error = await rejection(iterator.next(), spec.primary, spec.cleanup)
      await assert.rejects(iterator.next(), received => received === error)
      await assert.rejects(iterator.return(), received => received === error)
      assert.deepEqual(fixture.counts, { acquired: 1, reads: 1, ends: 1, closes: 0 })
    }
    const fixture = database([encoded({ id: 'A' })], { delayEnd: true })
    const iterator = new OutpointIterator(fixture.db)
    await iterator.next()
    const pending = iterator.return()
    const rejected = rejection(pending, 'Unable to end outpoint iterator')
    await tick()
    fixture.releaseEnd(new Error(payload))
    await rejected
    await rejection(iterator.next(), 'Unable to end outpoint iterator')
    assert.equal(fixture.counts.ends, 1)
  })

  await check('repeated terminal next and return never reacquire reread or double-end', async () => {
    for (const mode of ['EOF', 'early', 'unused']) {
      const fixture = database(mode === 'early' ? [encoded({ id: 'A' })] : [])
      const iterator = new OutpointIterator(fixture.db)
      if (mode !== 'unused') await iterator.next()
      await iterator.return()
      const counts = { ...fixture.counts }
      for (let i = 0; i < 3; i++) {
        assert.strictEqual(iterator[Symbol.asyncIterator](), iterator)
        assert.deepEqual(await iterator.next(), { done: true, value: undefined })
        assert.deepEqual(await iterator.return(), { done: true, value: undefined })
      }
      assert.deepEqual(fixture.counts, counts)
      assert.equal(fixture.counts.ends, mode === 'unused' ? 0 : 1)
      assert.equal(fixture.counts.acquired, mode === 'unused' ? 0 : 1)
      assert.equal(fixture.counts.closes, 0)
    }
  })

  await check('synchronous callbacks and method throws are contained with data-free terminal errors', async () => {
    const ordinary = database([encoded({ id: 'A' })], { sync: true })
    const iterator = new OutpointIterator(ordinary.db)
    assert.deepEqual(await iterator.next(), { done: false, value: { id: 'A' } })
    assert.deepEqual(await iterator.next(), { done: true, value: undefined })
    assert.equal(ordinary.counts.ends, 1)
    for (const [options, message, cleanup, expectedEnds] of [
      [{ throwOpen: true }, 'Unable to open outpoint iterator', false, 0],
      [{ throwRead: true }, 'Unable to read outpoint iterator', false, 1],
      [{ throwEnd: true }, 'Unable to end outpoint iterator', false, 1],
      [{ throwRead: true, throwEnd: true }, 'Unable to read outpoint iterator', true, 1],
    ]) {
      const fixture = database([], options)
      const item = new OutpointIterator(fixture.db)
      const error = await rejection(item.next(), message, cleanup)
      await assert.rejects(item.return(), received => received === error)
      await assert.rejects(item.next(), received => received === error)
      assert.equal(fixture.counts.ends, expectedEnds)
      assert.equal(fixture.counts.closes, 0)
    }
  })

  await check('long filtered scans use bounded stack and overlapping operations leave active work intact', async () => {
    const skipped = Array.from({ length: 10000 }, () => encoded({ frozen: true }))
    const fixture = database([...skipped, encoded({ id: 'LAST' })], { sync: true })
    const iterator = new OutpointIterator(fixture.db)
    assert.deepEqual(await iterator.next(), { done: false, value: { id: 'LAST' } })
    await iterator.return()
    assert.equal(fixture.counts.reads, 10001)
    assert.equal(fixture.counts.ends, 1)
    const held = database([encoded({ id: 'HELD' })], { delayRead: true })
    const heldIterator = new OutpointIterator(held.db)
    const pending = heldIterator.next()
    await assert.rejects(heldIterator.next(), { message: 'Outpoint iterator operation already pending' })
    await assert.rejects(heldIterator.return(), { message: 'Outpoint iterator operation already pending' })
    assert.deepEqual(held.counts, { acquired: 1, reads: 1, ends: 0, closes: 0 })
    held.releaseRead()
    assert.deepEqual(await pending, { done: false, value: { id: 'HELD' } })
    await heldIterator.return()
    assert.equal(held.counts.ends, 1)
    assert.equal(held.counts.closes, 0)
  })

  assert.equal(hash(source), before)
  assert.equal(hash(storeSource), storeBefore)
  const failed = rows.filter(row => !row.passed).length
  console.log(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: before },
    storeSource: { path: storeSource, sha256: storeBefore, executed: false },
    tests: rows.length, passed: rows.length - failed, failed, skipped: 0, rows,
    limits: 'Actual extracted OutpointIterator imported through native TypeScript. Public deterministic callback doubles only; no native LevelDB, package/typecheck/build, full Wallet, private data, network, funds, GUI or VM. No general concurrency/cancellation/timeout safety, force-close, restart, durability or schema acceptance claim.' }, null, 2))
  process.exitCode = failed ? 1 : 0
}
main().catch(error => {
  console.error(JSON.stringify({ node: process.version, executable: process.execPath,
    source: { path: source, sha256: hash(source) }, loadOrHarnessFailure: String(error.stack || error) }))
  process.exitCode = 1
})
