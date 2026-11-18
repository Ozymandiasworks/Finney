'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')
const { performance } = require('node:perf_hooks')

const expected = ['R01', 'R02', 'R03', 'R04', 'R05', 'R06']
const groups = []
const sessions = []
const providerHandles = []
const restorers = []
const cleanupErrors = []
const nativeLoad = { attempted: false, returned: false, entries: [] }
let LevelMessageStore
let level
let fixtureRoot
let main
let complete = false

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
function nextTurn() { return new Promise(resolve => setImmediate(resolve)) }
function observe(promise) {
  const state = { settled: false }
  state.done = promise.then(
    value => { state.settled = true; return { status: 'fulfilled', value } },
    reason => { state.settled = true; return { status: 'rejected', reason } },
  )
  return state
}
function errorRecord(error) {
  if (!error) return null
  return {
    name: error.name || typeof error,
    message: String(error.message || error),
    cause: error.cause ? errorRecord(error.cause) : undefined,
    cleanupError: error.cleanupError ? errorRecord(error.cleanupError) : undefined,
  }
}
function patch(object, key, wrapper) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key)
  const original = object[key]
  let restored = false
  object[key] = wrapper(original)
  const restore = () => {
    if (restored) return
    restored = true
    if (descriptor) Object.defineProperty(object, key, descriptor)
    else delete object[key]
  }
  restorers.push(restore)
  return restore
}
function message(index, time) {
  return {
    index, outbound: false, senderAddress: 'public-sender-marker',
    copartyAddress: 'public-recipient-marker',
    message: {
      outbound: false, status: 'public-synthetic', receivedTime: time,
      serverTime: time, items: [{ type: 'text', text: 'public opaque fixture' }],
      outpoints: [], senderAddress: 'public-sender-marker',
    },
  }
}
function makeStore(label, existingLocation) {
  const location = existingLocation || path.join(fixtureRoot, label)
  if (!existingLocation) fs.mkdirSync(location)
  const record = { label, location, store: new LevelMessageStore(location), watched: [] }
  sessions.push(record)
  return record
}
function watchOwned(record, events = []) {
  assert.equal(record.watched.length, 0)
  for (const [name, db] of [['data', record.store.openedDb], ['metadata', record.store.openedMetadataDb]]) {
    assert.ok(db, 'Expected both acquired handles')
    const state = { name, db, attempts: 0, completed: 0, failures: 0 }
    patch(db, 'close', original => async function (...args) {
      state.attempts++
      events.push(name + ':close:start')
      try {
        await original.apply(this, args)
        state.completed++
        events.push(name + ':close:done')
      } catch (error) {
        state.failures++
        throw error
      }
    })
    record.watched.push(state)
  }
  return events
}
function assertClosed(record) {
  assert.equal(record.watched.length, 2)
  for (const state of record.watched) {
    assert.equal(state.attempts, 1)
    assert.equal(state.completed, 1)
    assert.equal(state.failures, 0)
    assert.ok(state.db.isClosed())
  }
}
async function opened(label, existingLocation, events) {
  const record = makeStore(label, existingLocation)
  await record.store.Open()
  watchOwned(record, events)
  return record
}
async function group(id, run) {
  const started = performance.now()
  try {
    const evidence = await run()
    groups.push({ id, status: 'PASS', elapsedMs: performance.now() - started, evidence })
  } catch (error) {
    groups.push({ id, status: 'FAIL', elapsedMs: performance.now() - started, error: errorRecord(error) })
    throw error
  }
}
function inventory(root) {
  const result = []
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const filename = path.join(directory, entry.name)
      const stat = fs.lstatSync(filename)
      assert.ok(!stat.isSymbolicLink(), 'Unexpected fixture link')
      if (entry.isDirectory()) visit(filename)
      else {
        assert.ok(stat.isFile(), 'Unexpected fixture entry')
        const bytes = fs.readFileSync(filename)
        result.push({
          path: path.relative(root, filename).split(path.sep).join('/'),
          bytes: bytes.length,
          sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
        })
      }
    }
  }
  if (root && fs.existsSync(root)) visit(root)
  return result
}

async function run() {
  assert.equal(process.argv.length, 4, 'Pass absolute emitted class path and fresh fixture root')
  const modulePath = process.argv[2]
  fixtureRoot = process.argv[3]
  assert.ok(path.isAbsolute(modulePath))
  assert.ok(path.isAbsolute(fixtureRoot))
  assert.ok(!fs.existsSync(fixtureRoot), 'Fixture root must be fresh')
  fs.mkdirSync(fixtureRoot)
  const load = createRequire(modulePath)
  nativeLoad.attempted = true
  ;({ LevelMessageStore } = load(modulePath))
  level = load('level')
  nativeLoad.returned = true
  nativeLoad.entries = Object.keys(require.cache).filter(filename => filename.endsWith('.node'))
  nativeLoad.levelVersion = load('level/package.json').version
  nativeLoad.leveldownVersion = load('leveldown/package.json').version
  assert.equal(nativeLoad.levelVersion, '7.0.1')
  assert.equal(nativeLoad.leveldownVersion, '6.1.0')
  assert.deepEqual(nativeLoad.entries, [path.join(path.dirname(load.resolve('leveldown/package.json')), 'prebuilds', 'win32-x64', 'node.napi.node')])
  const mainEvents = []

  await group('R01', async () => {
    main = await opened('r01-main', undefined, mainEvents)
    const store = main.store
    const handles = [store.openedDb, store.openedMetadataDb]
    assert.equal(String(await store.metadataDb.get('schemaVersion')), '1')
    assert.equal(await store.getMessage('public-missing'), undefined)
    await assert.rejects(store.Open(), /Relay databases already opened/)
    assert.equal(store.openedDb, handles[0])
    assert.equal(store.openedMetadataDb, handles[1])
    assert.equal(store.closing, false)
    assert.deepEqual(main.watched.map(state => state.attempts), [0, 0])
    return { schema: 1, duplicateOpenRejected: true, originalHandleIdentityPreserved: true, leftOpenForR03: true }
  })

  await group('R02', async () => {
    const record = makeStore('r02-malformed-schema')
    const schemaPath = path.join(record.location, 'metadata')
    const seed = level(schemaPath)
    providerHandles.push(seed)
    await seed.put('schemaVersion', '{')
    await seed.close()
    assert.ok(seed.isClosed())
    const restore = patch(record.store, 'Close', original => async function () {
      watchOwned(record)
      return original.call(this)
    })
    let observedError
    try {
      await assert.rejects(record.store.Open(), error => {
        observedError = error
        return error instanceof SyntaxError && !error.cleanupError
      })
    } finally {
      restore()
    }
    assertClosed(record)
    const readback = level(schemaPath)
    providerHandles.push(readback)
    try {
      assert.equal(String(await readback.get('schemaVersion')), '{')
    } finally {
      await readback.close()
    }
    return {
      expectedSchemaError: errorRecord(observedError),
      originalErrorPreserved: true, bothOwnedClosesAttemptedAndCompleted: true,
      badFixtureUnchanged: true,
      limit: 'Malformed synthetic schema only; not general provider-open failure/readiness or OS fault evidence',
    }
  })

  await group('R03', async () => {
    const store = main.store
    await store.saveMessage(message('fifo-delete', 5))
    const gate = deferred()
    const entered = deferred()
    const restores = []
    restores.push(patch(store.db, 'batch', original => async function (...args) {
      mainEvents.push('save:start')
      entered.resolve()
      await gate.promise
      await original.apply(this, args)
      mainEvents.push('save:done')
    }))
    for (const [db, method, label] of [
      [store.db, 'del', 'delete'],
      [store.db, 'clear', 'clear-data'],
      [store.metadataDb, 'clear', 'clear-metadata'],
    ]) {
      restores.push(patch(db, method, original => async function (...args) {
        mainEvents.push(label + ':start')
        await original.apply(this, args)
        mainEvents.push(label + ':done')
      }))
    }
    const saving = observe(store.saveMessage(message('fifo-save', 10)))
    const deleting = observe(store.deleteMessage('fifo-delete'))
    const clearing = observe(store.clear())
    const closing = observe(store.Close())
    try {
      await entered.promise
      assert.deepEqual(mainEvents, ['save:start'])
      assert.equal(closing.settled, false)
      assert.deepEqual(main.watched.map(state => state.attempts), [0, 0])
      gate.resolve()
      const outcomes = await Promise.all([saving.done, deleting.done, clearing.done, closing.done])
      assert.ok(outcomes.every(outcome => outcome.status === 'fulfilled'))
      assert.deepEqual(mainEvents.slice(0, 8), [
        'save:start', 'save:done', 'delete:start', 'delete:done',
        'clear-data:start', 'clear-data:done', 'clear-metadata:start', 'clear-metadata:done',
      ])
      for (const name of ['data', 'metadata']) {
        assert.ok(mainEvents.indexOf(name + ':close:start') > mainEvents.indexOf('clear-metadata:done'))
      }
      assert.equal(store.schemaVersion, undefined)
      assertClosed(main)
      return { events: mainEvents.slice(), acceptedSaveDeleteClearDrainedInFifo: true, bothClosesAfterActualProviderWork: true }
    } finally {
      gate.resolve()
      await Promise.all([saving.done, deleting.done, clearing.done, closing.done])
      restores.reverse().forEach(restore => restore())
    }
  })

  await group('R04', async () => {
    const record = await opened('r04-closing-admission')
    const store = record.store
    await store.saveMessage(message('accepted-delete', 20))
    const gate = deferred()
    const entered = deferred()
    const calls = []
    const restores = []
    for (const [db, label, methods] of [
      [store.db, 'data', ['get', 'put', 'batch', 'del', 'clear']],
      [store.metadataDb, 'metadata', ['get', 'put', 'clear']],
    ]) {
      for (const method of methods) {
        restores.push(patch(db, method, original => async function (...args) {
          calls.push(label + ':' + method)
          if (label === 'data' && method === 'del') {
            entered.resolve()
            await gate.promise
          }
          return original.apply(this, args)
        }))
      }
    }
    const deleting = observe(store.deleteMessage('accepted-delete'))
    const closing = observe(store.Close())
    try {
      await entered.promise
      const before = calls.slice()
      assert.deepEqual(before, ['data:del'])
      for (const invoke of [
        () => store.saveMessage(message('late-save', 30)),
        () => store.deleteMessage('late-delete'),
        () => store.clear(),
        () => store.mostRecentMessageTime(),
        () => store.mostRecentMessageTime(40),
      ]) {
        await assert.rejects(invoke(), /Relay message store is closing or closed/)
      }
      assert.deepEqual(calls, before)
      assert.equal(closing.settled, false)
      assert.deepEqual(record.watched.map(state => state.attempts), [0, 0])
      gate.resolve()
      assert.equal((await deleting.done).status, 'fulfilled')
      assert.equal((await closing.done).status, 'fulfilled')
      assertClosed(record)
      return { lateCallsRejected: 5, noNewProviderCallsFromLateWork: true, acceptedDeleteCompletedBeforeBothCloses: true }
    } finally {
      gate.resolve()
      await Promise.all([deleting.done, closing.done])
      restores.reverse().forEach(restore => restore())
    }
  })

  await group('R05', async () => {
    const record = await opened('r05-delete-failure')
    const store = record.store
    const keep = message('keep-after-delete-error', 1)
    const after = message('accepted-after-error', 30)
    await store.saveMessage(keep)
    const expectedError = new Error('Expected synthetic provider-delete rejection')
    const restore = patch(store.db, 'del', original => async function (key) {
      if (key === keep.index) throw expectedError
      return original.call(this, key)
    })
    const deleting = observe(store.deleteMessage(keep.index))
    const saving = observe(store.saveMessage(after))
    const cursor = observe(store.mostRecentMessageTime(33))
    const closing = observe(store.Close())
    try {
      const outcomes = await Promise.all([deleting.done, saving.done, cursor.done, closing.done])
      assert.equal(outcomes[0].status, 'rejected')
      assert.equal(outcomes[0].reason, expectedError)
      assert.equal(outcomes[1].status, 'fulfilled')
      assert.deepEqual(outcomes[2], { status: 'fulfilled', value: 33 })
      assert.equal(outcomes[3].status, 'fulfilled')
      assertClosed(record)
    } finally {
      await Promise.all([deleting.done, saving.done, cursor.done, closing.done])
      restore()
    }
    const reopened = await opened('r05-readback', record.location)
    assert.deepEqual(await reopened.store.getMessage(keep.index), keep)
    assert.deepEqual(await reopened.store.getMessage(after.index), after)
    assert.equal(await reopened.store.mostRecentMessageTime(), 33)
    await reopened.store.Close()
    assertClosed(reopened)
    return { exactPerCallError: true, laterAcceptedSaveAndCursorDrained: true, bothStoreSessionsClosed: true, actualProviderReadback: true, osFailureClaim: false }
  })

  await group('R06', async () => {
    const record = await opened('r06-clear')
    const store = record.store
    const sample = message('cleared-message', 50)
    await store.saveMessage(sample)
    assert.equal(store.schemaVersion, 1)
    await store.clear()
    assert.equal(store.schemaVersion, undefined)
    assert.equal(await store.getMessage(sample.index), undefined)
    assert.equal(await store.mostRecentMessageTime(), 0)
    await assert.rejects(store.metadataDb.get('schemaVersion'), error => error.type === 'NotFoundError')
    const handles = [store.openedDb, store.openedMetadataDb]
    await store.Close()
    assertClosed(record)
    await assert.rejects(store.Open(), /Relay message store is closing or closed/)
    await store.Close()
    assertClosed(record)
    assert.equal(store.openedDb, handles[0])
    assert.equal(store.openedMetadataDb, handles[1])
    const reopened = await opened('r06-readback', record.location)
    assert.equal(String(await reopened.store.metadataDb.get('schemaVersion')), '1')
    assert.equal(await reopened.store.getMessage(sample.index), undefined)
    assert.equal(await reopened.store.mostRecentMessageTime(), 0)
    await reopened.store.Close()
    assertClosed(reopened)

    const partial = await opened('r06-partial-clear')
    await partial.store.saveMessage(message('partial-clear-message', 60))
    const expectedError = new Error('Expected synthetic metadata-clear rejection')
    const restore = patch(partial.store.metadataDb, 'clear', () => async function () { throw expectedError })
    try {
      const outcome = await observe(partial.store.clear()).done
      assert.equal(outcome.status, 'rejected')
      assert.equal(outcome.reason, expectedError)
      assert.equal(await partial.store.getMessage('partial-clear-message'), undefined)
      assert.equal(await partial.store.mostRecentMessageTime(), 0)
      assert.equal(String(await partial.store.metadataDb.get('schemaVersion')), '1')
      assert.equal(partial.store.schemaVersion, 1)
    } finally {
      restore()
      await partial.store.Close()
    }
    assertClosed(partial)
    return {
      successfulClearInvalidatesCache: true, readbackEmptyAndNewInstanceSchemaInitialized: true,
      originalInstanceRemainsTerminal: true, repeatedCloseDoesNotReclose: true,
      expectedPartialClearFailurePropagated: true,
      partialEffects: 'Message/cursor provider cleared; metadata/schema preserved; no rollback or clear retry',
      osFailureOrCrossProviderTransactionClaim: false,
    }
  })
}

async function finish(error) {
  for (const restore of restorers.reverse()) {
    try { restore() } catch (cleanupError) { cleanupErrors.push({ stage: 'restore', error: errorRecord(cleanupError) }) }
  }
  for (const record of sessions) {
    const handles = [record.store.openedDb, record.store.openedMetadataDb].filter(Boolean)
    if (handles.some(db => !db.isClosed())) {
      try { await record.store.Close() } catch (cleanupError) { cleanupErrors.push({ stage: record.label, error: errorRecord(cleanupError) }) }
      for (const db of handles) {
        if (!db.isClosed()) {
          try { await db.close() } catch (cleanupError) { cleanupErrors.push({ stage: record.label + ':owned-handle', error: errorRecord(cleanupError) }) }
        }
      }
    }
  }
  for (const db of providerHandles) {
    if (!db.isClosed()) {
      try { await db.close() } catch (cleanupError) { cleanupErrors.push({ stage: 'fixture-provider', error: errorRecord(cleanupError) }) }
    }
  }
  const states = sessions.map(record => ({
    label: record.label,
    closes: record.watched.map(state => ({
      name: state.name, attempts: state.attempts, completed: state.completed,
      failures: state.failures, closed: state.db.isClosed(),
    })),
    ownedClosed: [record.store.openedDb, record.store.openedMetadataDb].filter(Boolean).every(db => db.isClosed()),
  }))
  const passed = groups.filter(group => group.status === 'PASS').length
  const failed = groups.filter(group => group.status === 'FAIL').length
  const unexecuted = expected.filter(id => !groups.some(group => group.id === id))
  const success = !error && passed === expected.length && failed === 0 &&
    unexecuted.length === 0 && cleanupErrors.length === 0 &&
    states.every(state => state.ownedClosed) && providerHandles.every(db => db.isClosed())
  const report = {
    node: process.version, platform: process.platform, arch: process.arch, pid: process.pid,
    emittedModule: process.argv[2], fixtureRoot, nativeLoad, groups,
    passed, failed, skipped: 0, unexecuted, success, fatalError: errorRecord(error),
    sessions: states, fixtureProviderHandlesClosed: providerHandles.every(db => db.isClosed()),
    cleanupErrors, fixtures: inventory(fixtureRoot),
    limits: [
      'Actual class and Level provider; controlled gates/rejections are synthetic seams, not OS faults',
      'No full caller/interface-await integration, active iterator shutdown or concurrent Open/Close qualification',
      'No general provider-open readiness/error, cleanup-failure execution, cross-provider rollback or power-loss claim',
      'No wallet, custody, signing, network, funds, GUI, VM or full application execution',
    ],
  }
  complete = true
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = success ? 0 : 1
}

process.once('beforeExit', () => {
  if (!complete) {
    console.error('Storage lifecycle regression did not reach its completion record')
    process.exitCode = 1
  }
})
run().then(() => finish(), error => finish(error)).catch(error => {
  console.error(errorRecord(error))
  process.exitCode = 1
})
