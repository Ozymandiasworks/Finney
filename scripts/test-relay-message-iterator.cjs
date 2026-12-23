const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const source = path.join(root, 'src/cashweb/relay/storage/message-iterator.ts')
const store = path.join(root, 'src/cashweb/relay/storage/level-storage.ts')
const marker = 'synthetic-public-message-marker'
const lastServerTimeKey = 'lastServerTime'
const tick = () => new Promise(resolve => setImmediate(resolve))
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const done = { done: true, value: undefined }

function message(index) {
  return {
    message: {
      outbound: false,
      status: 'received',
      receivedTime: 1,
      serverTime: 2,
      items: [{ type: 'text', text: marker + '-' + index }],
      outpoints: [],
      senderAddress: 'synthetic-sender',
    },
    index,
    outbound: false,
    senderAddress: 'synthetic-sender',
    copartyAddress: 'synthetic-recipient',
  }
}

function database(options = {}) {
  const state = { opens: 0, reads: 0, ends: 0, closes: 0 }
  const records = options.records || []
  const dispatch = options.sync ? fn => fn() : queueMicrotask
  const cursor = {
    next(callback) {
      state.reads += 1
      if (options.throwNext) throw new Error(marker)
      const index = state.reads - 1
      dispatch(() => {
        if (options.onNext) return options.onNext(callback, index)
        if (options.readError) return callback(new Error(marker), 'error-key', '{' + marker)
        if (index >= records.length) return callback(null, undefined, undefined)
        const record = records[index]
        callback(null, record.key, record.value)
      })
    },
    end(callback) {
      state.ends += 1
      if (options.throwEnd) throw new Error(marker)
      dispatch(() => {
        if (options.onEnd) return options.onEnd(callback)
        callback(options.endError ? new Error(marker) : null)
      })
    },
  }
  const db = {
    iterator(settings) {
      assert.deepEqual(settings, {})
      state.opens += 1
      if (options.throwOpen) throw new Error(marker)
      return cursor
    },
    close() {
      state.closes += 1
    },
    get() {
      assert.equal(state.closes, 0)
      return 'shared-database-still-owned-by-store'
    },
  }
  return { db, state }
}

async function rejection(promise, expected) {
  let captured
  await assert.rejects(promise, error => {
    captured = error
    assert.equal(error.message, expected)
    assert.equal(error.cause, undefined)
    assert.equal(String(error.stack).includes(marker), false)
    if (error.cleanupError) {
      assert.equal(error.cleanupError.message, 'Unable to end message iterator')
      assert.equal(String(error.cleanupError.stack).includes(marker), false)
    }
    return true
  })
  return captured
}

async function sticky(iterator, error) {
  await assert.rejects(iterator.next(), actual => actual === error)
  await assert.rejects(iterator.return(), actual => actual === error)
  assert.equal(iterator[Symbol.asyncIterator](), iterator)
}

async function main() {
  const hashesBefore = { module: digest(source), store: digest(store), test: digest(__filename) }
  const { MessageIterator } = await import(pathToFileURL(source).href)
  const integration = fs.readFileSync(store, 'utf8')
  assert.match(integration, /import \{ MessageIterator(?:, scopedRelayCursorPrefix)? \} from '\.\/message-iterator'/)
  assert.match(
    integration,
    /return new MessageIterator\(this\.db, metadataKeys\.lastServerTime, \(\) =>\s*this\.assertNotClosing\(\),\s*\)/,
  )
  assert.doesNotMatch(integration, /class MessageIterator/)
  const tests = []

  tests.push(['normal records preserve order, contents and empty keys', async () => {
    const expected = [message('first'), message('second'), message('third')]
    const fixture = database({
      records: expected.map((value, index) => ({
        key: index === 0 ? '' : value.index,
        value: JSON.stringify(value),
      })),
    })
    const actual = []
    for await (const value of new MessageIterator(fixture.db, lastServerTimeKey)) actual.push(value)
    assert.deepEqual(actual, expected)
    assert.deepEqual(fixture.state, { opens: 1, reads: 4, ends: 1, closes: 0 })
    assert.equal(fixture.db.get(), 'shared-database-still-owned-by-store')
  }])

  tests.push(['lazy direct next and repeated iterable access do not reset the cursor', async () => {
    const expected = [message('first'), message('second')]
    const fixture = database({
      records: expected.map(value => ({ key: value.index, value: JSON.stringify(value) })),
    })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    assert.equal(iterator[Symbol.asyncIterator](), iterator)
    assert.equal(iterator[Symbol.asyncIterator](), iterator)
    assert.equal(fixture.state.opens, 0)
    assert.deepEqual(await iterator.next(), { done: false, value: expected[0] })
    assert.equal(iterator[Symbol.asyncIterator](), iterator)
    assert.deepEqual(await iterator.next(), { done: false, value: expected[1] })
    assert.deepEqual(await iterator.next(), done)
    assert.deepEqual(await iterator.next(), done)
    assert.deepEqual(await iterator.return(), done)
    assert.deepEqual(fixture.state, { opens: 1, reads: 3, ends: 1, closes: 0 })
  }])

  tests.push(['EOF settles only after the end callback succeeds', async () => {
    let end
    const fixture = database({ onEnd: callback => { end = callback } })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    let settled = false
    const pending = iterator.next().then(value => { settled = true; return value })
    await tick()
    assert.equal(typeof end, 'function')
    assert.equal(settled, false)
    await rejection(iterator.next(), 'Message iterator operation already pending')
    await rejection(iterator.return(), 'Message iterator operation already pending')
    end(null)
    assert.deepEqual(await pending, done)
    assert.deepEqual(await iterator.return(), done)
    assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
  }])

  tests.push(['early break awaits cursor cleanup and leaves the shared database open', async () => {
    let end
    const fixture = database({
      records: [{ key: 'first', value: JSON.stringify(message('first')) }],
      onEnd: callback => { end = callback },
    })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    let completed = false
    const loop = (async () => {
      for await (const value of iterator) {
        assert.equal(value.index, 'first')
        break
      }
      completed = true
    })()
    await tick()
    assert.equal(completed, false)
    assert.equal(fixture.state.ends, 1)
    assert.equal(fixture.state.closes, 0)
    end(null)
    await loop
    assert.equal(completed, true)
    assert.deepEqual(await iterator.return(), done)
    assert.deepEqual(await iterator.next(), done)
    assert.equal(fixture.db.get(), 'shared-database-still-owned-by-store')
    assert.equal(fixture.state.ends, 1)
  }])

  tests.push(['return before start is terminal without opening or closing a database', async () => {
    const fixture = database()
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    assert.deepEqual(await iterator.return(), done)
    assert.deepEqual(await iterator.return(), done)
    assert.equal(iterator[Symbol.asyncIterator](), iterator)
    assert.deepEqual(await iterator.next(), done)
    assert.deepEqual(fixture.state, { opens: 0, reads: 0, ends: 0, closes: 0 })
  }])

  tests.push(['asynchronous read failure with data does not fall through and waits for cleanup', async () => {
    let end
    const fixture = database({ readError: true, onEnd: callback => { end = callback } })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    let settled = false
    const outcome = iterator.next().then(
      () => { throw new Error('Unexpected yield after read failure') },
      error => { settled = true; return error },
    )
    await tick()
    assert.equal(settled, false)
    assert.equal(typeof end, 'function')
    end(null)
    const error = await outcome
    await rejection(Promise.reject(error), 'Unable to read message iterator')
    await sticky(iterator, error)
    assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
  }])

  tests.push(['malformed and non-object records fail inside the promise with data-free errors', async () => {
    const values = ['{' + marker, 'null', '1', 'true', JSON.stringify(marker), '[]', undefined]
    for (const value of values) {
      for (const sync of [false, true]) {
        const fixture = database({ records: [{ key: 'invalid', value }], sync })
        const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
        const error = await rejection(iterator.next(), 'Invalid stored message')
        assert.equal(error.cleanupError, undefined)
        await sticky(iterator, error)
        assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
      }
    }
  }])

  tests.push(['EOF, return and combined failures retain failed cleanup without repeated end', async () => {
    for (const variant of ['eof', 'return', 'read', 'parse']) {
      const fixture = database({
        endError: true,
        readError: variant === 'read',
        records: variant === 'return'
          ? [{ key: 'first', value: JSON.stringify(message('first')) }]
          : variant === 'parse' ? [{ key: 'bad', value: '{' + marker }] : [],
      })
      const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
      if (variant === 'return') await iterator.next()
      const expected = variant === 'read' ? 'Unable to read message iterator'
        : variant === 'parse' ? 'Invalid stored message' : 'Unable to end message iterator'
      const error = await rejection(variant === 'return' ? iterator.return() : iterator.next(), expected)
      if (variant === 'read' || variant === 'parse') {
        assert.equal(error.cleanupError.message, 'Unable to end message iterator')
      }
      await sticky(iterator, error)
      assert.equal(fixture.state.ends, 1)
      assert.equal(fixture.state.closes, 0)
    }
  }])

  tests.push(['synchronous callbacks and open, next and end throws stay contained', async () => {
    const value = message('synchronous')
    const success = database({ sync: true, records: [{ key: 'sync', value: JSON.stringify(value) }] })
    const successful = new MessageIterator(success.db, lastServerTimeKey)
    assert.deepEqual(await successful.next(), { done: false, value })
    assert.deepEqual(await successful.next(), done)
    assert.deepEqual(success.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
    for (const [option, expected, ends] of [
      ['throwOpen', 'Unable to open message iterator', 0],
      ['throwNext', 'Unable to read message iterator', 1],
      ['throwEnd', 'Unable to end message iterator', 1],
    ]) {
      const fixture = database({ [option]: true, sync: true })
      const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
      const error = await rejection(iterator.next(), expected)
      await sticky(iterator, error)
      assert.equal(fixture.state.opens, 1)
      assert.equal(fixture.state.ends, ends)
      assert.equal(fixture.state.closes, 0)
    }
    const both = database({ throwNext: true, throwEnd: true })
    const iterator = new MessageIterator(both.db, lastServerTimeKey)
    const error = await rejection(iterator.next(), 'Unable to read message iterator')
    assert.equal(error.cleanupError.message, 'Unable to end message iterator')
    await sticky(iterator, error)
    assert.equal(both.state.ends, 1)
  }])

  tests.push(['overlapping operations reject without replacing or advancing the active read', async () => {
    let read
    const fixture = database({ onNext: callback => { read = callback } })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    const pending = iterator.next()
    await tick()
    assert.equal(iterator[Symbol.asyncIterator](), iterator)
    await rejection(iterator.next(), 'Message iterator operation already pending')
    await rejection(iterator.return(), 'Message iterator operation already pending')
    assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 0, closes: 0 })
    const value = message('held-read')
    read(null, 'held-read', JSON.stringify(value))
    assert.deepEqual(await pending, { done: false, value })
    assert.deepEqual(await iterator.return(), done)
    assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
  }])

  tests.push(['R30-01: zero and positive metadata preserve message order at every position', async () => {
    const expected = [message('first'), message('second')]
    for (const timestamp of [0, 1720000000]) {
      for (const position of [0, 1, 2]) {
        const records = expected.map(value => ({ key: value.index, value: JSON.stringify(value) }))
        records.splice(position, 0, { key: lastServerTimeKey, value: JSON.stringify(timestamp) })
        const fixture = database({ records })
        const actual = []
        for await (const value of new MessageIterator(fixture.db, lastServerTimeKey)) actual.push(value)
        assert.deepEqual(actual, expected)
        assert.deepEqual(fixture.state, { opens: 1, reads: 4, ends: 1, closes: 0 })
      }
      for (const sync of [false, true]) {
        const fixture = database({
          sync,
          records: [{ key: lastServerTimeKey, value: JSON.stringify(timestamp) }],
        })
        const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
        assert.deepEqual(await iterator.next(), done)
        assert.deepEqual(await iterator.next(), done)
        assert.deepEqual(await iterator.return(), done)
        assert.deepEqual(fixture.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
      }
    }
  }])

  tests.push(['R30-01: only the exact reserved key is excluded and read errors still fail', async () => {
    for (const key of ['lastServerTime-extra', 'xlastServerTime', 'LASTSERVERTIME', 'schemaVersion', 'message-digest']) {
      for (const timestamp of [0, 1720000000]) {
        const fixture = database({
          records: [
            { key: lastServerTimeKey, value: '0' },
            { key, value: JSON.stringify(timestamp) },
            { key: 'unreached', value: JSON.stringify(message('unreached')) },
          ],
        })
        const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
        const error = await rejection(iterator.next(), 'Invalid stored message')
        await sticky(iterator, error)
        assert.deepEqual(fixture.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
      }
    }
    const fixture = database({
      onNext(callback, index) {
        if (index === 0) return callback(null, lastServerTimeKey, '0')
        callback(new Error(marker), lastServerTimeKey, '1720000000')
      },
    })
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
    const error = await rejection(iterator.next(), 'Unable to read message iterator')
    await sticky(iterator, error)
    assert.deepEqual(fixture.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
  }])

  tests.push(['R30-01: metadata-only EOF waits for cleanup and retains overlap/failure guards', async () => {
    for (const endFailure of [false, true]) {
      let end
      const fixture = database({
        records: [{ key: lastServerTimeKey, value: '0' }],
        onEnd: callback => { end = callback },
      })
      const iterator = new MessageIterator(fixture.db, lastServerTimeKey)
      let settled = false
      const outcome = iterator.next().then(
        value => { settled = true; return { value } },
        error => { settled = true; return { error } },
      )
      await tick()
      assert.equal(settled, false)
      assert.equal(typeof end, 'function')
      assert.equal(iterator[Symbol.asyncIterator](), iterator)
      await rejection(iterator.next(), 'Message iterator operation already pending')
      await rejection(iterator.return(), 'Message iterator operation already pending')
      assert.deepEqual(fixture.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
      end(endFailure ? new Error(marker) : null)
      const result = await outcome
      if (endFailure) {
        await rejection(Promise.reject(result.error), 'Unable to end message iterator')
        await sticky(iterator, result.error)
      } else {
        assert.deepEqual(result.value, done)
        assert.deepEqual(await iterator.return(), done)
        assert.deepEqual(await iterator.next(), done)
      }
      assert.deepEqual(fixture.state, { opens: 1, reads: 2, ends: 1, closes: 0 })
    }
  }])

  tests.push(['terminal close refuses a lazy cursor without opening or ending anything', async () => {
    const fixture = database()
    let closing = false
    const guard = () => {
      if (closing) throw new Error('Relay message store is closing or closed')
    }
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey, guard)
    const returned = new MessageIterator(fixture.db, lastServerTimeKey, guard)
    closing = true
    const error = await rejection(iterator.next(), 'Unable to open message iterator')
    await sticky(iterator, error)
    assert.deepEqual(await returned.return(), done)
    assert.deepEqual(await returned.next(), done)
    assert.deepEqual(fixture.state, { opens: 0, reads: 0, ends: 0, closes: 0 })
  }])

  tests.push(['terminal close refuses the next cursor read and ends its admitted cursor once', async () => {
    const first = message('first')
    const fixture = database({
      records: [{ key: first.index, value: JSON.stringify(first) }],
    })
    let closing = false
    const iterator = new MessageIterator(fixture.db, lastServerTimeKey, () => {
      if (closing) throw new Error('Relay message store is closing or closed')
    })
    assert.deepEqual(await iterator.next(), { done: false, value: first })
    closing = true
    const error = await rejection(iterator.next(), 'Unable to read message iterator')
    await sticky(iterator, error)
    assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
  }])

  tests.push(['terminal close permits a held read to settle but fences metadata continuation', async () => {
    for (const metadata of [true, false]) {
      let callback
      const fixture = database({
        onNext(read, index) {
          assert.equal(index, 0)
          callback = read
        },
      })
      let closing = false
      const iterator = new MessageIterator(fixture.db, lastServerTimeKey, () => {
        if (closing) throw new Error('Relay message store is closing or closed')
      })
      const pending = iterator.next()
      const observed = pending.then(value => ({ value }), error => ({ error }))
      await tick()
      assert.equal(typeof callback, 'function')
      closing = true
      if (metadata) {
        callback(null, lastServerTimeKey, '0')
        const { error } = await observed
        await rejection(Promise.reject(error), 'Unable to read message iterator')
        await sticky(iterator, error)
      } else {
        const first = message('held')
        callback(null, first.index, JSON.stringify(first))
        assert.deepEqual(await observed, { value: { done: false, value: first } })
        assert.deepEqual(await iterator.return(), done)
      }
      assert.deepEqual(fixture.state, { opens: 1, reads: 1, ends: 1, closes: 0 })
    }
  }])

  const results = []
  for (const [name, run] of tests) {
    let timer
    try {
      await Promise.race([
        run(),
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(new Error('Focused test timeout')), 5000)
        }),
      ])
      results.push({ name, status: 'passed' })
    } catch (error) {
      results.push({ name, status: 'failed', error: error.message, stack: error.stack })
    } finally {
      clearTimeout(timer)
    }
  }
  const hashesAfter = { module: digest(source), store: digest(store), test: digest(__filename) }
  assert.deepEqual(hashesAfter, hashesBefore)
  const failed = results.filter(result => result.status === 'failed').length
  console.log(JSON.stringify({
    runtime: process.version,
    executable: process.execPath,
    cwd: process.cwd(),
    evidenceType: 'Actual production iterator class with synthetic callback doubles',
    nativeDatabaseExecuted: false,
    storeExecuted: false,
    storeIntegration: 'Static import and construction checks only',
    passed: results.length - failed,
    failed,
    skipped: 0,
    hashesBefore,
    hashesAfter,
    results,
  }, null, 2))
  if (failed) process.exitCode = 1
}

main().catch(error => {
  console.error(error.stack || error.message)
  process.exitCode = 1
})
