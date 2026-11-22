const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { inspect } = require('node:util')
const { pathToFileURL } = require('node:url')

const root = path.resolve(__dirname, '..')
const source = path.join(root, 'src/cashweb/relay/storage/close-databases.ts')
const store = path.join(root, 'src/cashweb/relay/storage/level-storage.ts')
const marker = 'synthetic-private-database-path'
const expectedError = 'Unable to close relay databases'
const tick = () => new Promise(resolve => setImmediate(resolve))
const digest = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

function deferred() {
  let resolve
  let reject
  const promise = new Promise((accept, fail) => { resolve = accept; reject = fail })
  return { promise, resolve, reject }
}

function database(action) {
  const state = { closes: 0, otherOperations: 0 }
  const db = {
    close() {
      state.closes += 1
      return action()
    },
  }
  for (const method of ['open', 'get', 'put', 'del', 'clear', 'iterator']) {
    db[method] = () => {
      state.otherOperations += 1
      throw new Error('Unexpected operation: ' + method)
    }
  }
  return { db, state }
}

function observe(promise) {
  const state = { settled: false }
  const result = promise.then(
    value => { state.settled = true; return { value } },
    error => { state.settled = true; return { error } },
  )
  return { state, result }
}

function assertSanitized(error, originals, failedRoles) {
  assert.ok(error instanceof Error)
  assert.equal(error.message, expectedError)
  assert.equal(error.cause, undefined)
  assert.equal(error.name, 'Error')
  assert.deepEqual(error.failedDatabaseRoles, failedRoles)
  assert.ok(Object.isFrozen(error.failedDatabaseRoles))
  assert.deepEqual(Object.getOwnPropertyNames(error).sort(), [
    'failedDatabaseRoles', 'message', 'stack',
  ])
  assert.equal(inspect(error, { depth: 10 }).includes(marker), false)
  for (const original of originals) assert.notEqual(error, original)
}

async function main() {
  const hashesBefore = { helper: digest(source), store: digest(store), test: digest(__filename) }
  const { closeDatabases } = await import(pathToFileURL(source).href)
  const integration = fs.readFileSync(store, 'utf8')
  assert.match(integration, /import \{ closeDatabases \} from '\.\/close-databases'/)
  assert.match(
    integration,
    /this\.pendingWrites\.then\(\(\) =>\s*closeDatabases\(this\.openedDb, this\.openedMetadataDb\),\s*\)/,
  )

  assert.match(integration, /await this\.Close\(\)\s*\} catch \(cleanupError\)/)
  assert.match(integration, /failure\.cause = error\s+failure\.cleanupError = cleanupError\s+throw failure/)

  const tests = []

  tests.push(['both delayed closes are attempted and success waits for both in either order', async () => {
    for (const first of [0, 1]) {
      const waits = [deferred(), deferred()]
      const fixtures = waits.map(wait => database(() => wait.promise))
      const observed = observe(closeDatabases(fixtures[0].db, fixtures[1].db))
      await tick()
      assert.deepEqual(fixtures.map(fixture => fixture.state.closes), [1, 1])
      assert.equal(observed.state.settled, false)
      waits[first].resolve()
      await tick()
      assert.equal(observed.state.settled, false)
      waits[1 - first].resolve()
      assert.deepEqual(await observed.result, { value: undefined })
      assert.deepEqual(fixtures.map(fixture => fixture.state), [
        { closes: 1, otherOperations: 0 },
        { closes: 1, otherOperations: 0 },
      ])
    }
  }])

  tests.push(['an asynchronous close failure still waits for the other close', async () => {
    for (const failed of [0, 1]) {
      const waits = [deferred(), deferred()]
      const fixtures = waits.map(wait => database(() => wait.promise))
      const original = new Error(marker + '-async')
      const observed = observe(closeDatabases(fixtures[0].db, fixtures[1].db))
      waits[failed].reject(original)
      await tick()
      assert.deepEqual(fixtures.map(fixture => fixture.state.closes), [1, 1])
      assert.equal(observed.state.settled, false)
      waits[1 - failed].resolve()
      const result = await observed.result
      assertSanitized(result.error, [original], [failed === 0 ? 'messages' : 'metadata'])
      assert.deepEqual(fixtures.map(fixture => fixture.state.otherOperations), [0, 0])
    }
  }])

  tests.push(['a synchronous throw still attempts and awaits the other close', async () => {
    for (const failed of [0, 1]) {
      const other = deferred()
      const original = new Error(marker + '-sync')
      const throwing = database(() => { throw original })
      const waiting = database(() => other.promise)
      const fixtures = failed === 0 ? [throwing, waiting] : [waiting, throwing]
      const observed = observe(closeDatabases(fixtures[0].db, fixtures[1].db))
      await tick()
      assert.deepEqual(fixtures.map(fixture => fixture.state.closes), [1, 1])
      assert.equal(observed.state.settled, false)
      other.resolve()
      const result = await observed.result
      assertSanitized(result.error, [original], [failed === 0 ? 'messages' : 'metadata'])
      assert.deepEqual(fixtures.map(fixture => fixture.state.otherOperations), [0, 0])
    }
  }])

  tests.push(['two failed closes produce one fixed error without raw errors or paths', async () => {
    for (const synchronous of [false, true]) {
      const waits = [deferred(), deferred()]
      const originals = [
        Object.assign(new Error(marker + '-message'), { databasePath: marker, cause: new Error(marker) }),
        Object.assign(new Error(marker + '-metadata'), { databasePath: marker }),
      ]
      const fixtures = waits.map((wait, index) => database(() => {
        if (synchronous) throw originals[index]
        return wait.promise
      }))
      const observed = observe(closeDatabases(fixtures[0].db, fixtures[1].db))
      if (!synchronous) {
        waits[1].reject(originals[1])
        await tick()
        assert.equal(observed.state.settled, false)
        waits[0].reject(originals[0])
      }
      const result = await observed.result
      assertSanitized(result.error, originals, ['messages', 'metadata'])
      assert.deepEqual(fixtures.map(fixture => fixture.state), [
        { closes: 1, otherOperations: 0 },
        { closes: 1, otherOperations: 0 },
      ])
    }
  }])

  tests.push(['partial or empty handle sets do not acquire resources and await present handles', async () => {
    for (const handles of [[], [undefined], [undefined, undefined]]) {
      assert.equal(await closeDatabases(...handles), undefined)
    }
    for (const side of [0, 1]) {
      const wait = deferred()
      const fixture = database(() => wait.promise)
      const handles = side === 0 ? [fixture.db, undefined] : [undefined, fixture.db]
      const observed = observe(closeDatabases(...handles))
      await tick()
      assert.equal(fixture.state.closes, 1)
      assert.equal(observed.state.settled, false)
      wait.resolve()
      assert.deepEqual(await observed.result, { value: undefined })
      assert.deepEqual(fixture.state, { closes: 1, otherOperations: 0 })

      const original = new Error(marker + '-partial')
      const failed = database(() => Promise.reject(original))
      const failingHandles = side === 0 ? [failed.db, undefined] : [undefined, failed.db]
      const result = await observe(closeDatabases(...failingHandles)).result
      assertSanitized(result.error, [original], [side === 0 ? 'messages' : 'metadata'])
      assert.deepEqual(failed.state, { closes: 1, otherOperations: 0 })
    }
  }])

  tests.push(['duplicate handles close once per invocation and unrelated handles remain untouched', async () => {
    const outside = database(() => { throw new Error('Unowned handle closed') })
    const owned = database(() => Promise.resolve())
    assert.equal(await closeDatabases(owned.db, owned.db), undefined)
    assert.deepEqual(owned.state, { closes: 1, otherOperations: 0 })
    assert.equal(await closeDatabases(owned.db, owned.db), undefined)
    assert.deepEqual(owned.state, { closes: 2, otherOperations: 0 })
    assert.deepEqual(outside.state, { closes: 0, otherOperations: 0 })

    const original = new Error(marker + '-duplicate')
    const failing = database(() => { throw original })
    const result = await observe(closeDatabases(failing.db, failing.db)).result
    assertSanitized(result.error, [original], ['messages', 'metadata'])
    assert.deepEqual(failing.state, { closes: 1, otherOperations: 0 })
    assert.deepEqual(outside.state, { closes: 0, otherOperations: 0 })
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

  const hashesAfter = { helper: digest(source), store: digest(store), test: digest(__filename) }
  assert.deepEqual(hashesAfter, hashesBefore)
  const failed = results.filter(result => result.status === 'failed').length
  console.log(JSON.stringify({
    runtime: process.version,
    executable: process.execPath,
    cwd: process.cwd(),
    evidenceType: 'Actual production close helper with synthetic database handles',
    nativeDatabaseExecuted: false,
    fullStoreExecuted: false,
    storeIntegration: 'Static write-drain and Open cleanup forwarding assertions only',
    invocationSemantics: 'Deduplication per call; no global once-ever or concurrent Close guarantee',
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
