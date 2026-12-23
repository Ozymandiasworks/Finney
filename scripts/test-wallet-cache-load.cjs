const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')

const groups = []
const cleanupErrors = []
const sessions = []
const ids = ['L01', 'L02', 'L03', 'L04', 'L05']
let fixtureRoot
let nativeLoad
let LevelUtxoStore

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
}

function record(txId, options = {}) {
  return {
    address: 'PUBLIC-OPAQUE-ADDRESS',
    privKey: 'PUBLIC-OPAQUE-NOT-A-KEY',
    satoshis: 1,
    txId,
    outputIndex: 0,
    type: 'public-fixture',
    ...options,
  }
}

function snapshot(cache) {
  return { entries: Array.from(cache), json: JSON.stringify(Array.from(cache)) }
}

function unchanged(store, cache, before) {
  assert.equal(store.getUtxoMap(), cache)
  assert.deepEqual(Array.from(cache.keys()), before.entries.map(([id]) => id))
  for (const [id, value] of before.entries) assert.equal(cache.get(id), value)
  assert.equal(JSON.stringify(Array.from(cache)), before.json)
}

function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}

async function bounded(promise) {
  let timer
  try {
    return await Promise.race([
      promise,
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Gate observation timed out')), 3000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

function instrumentIterator(db, gateAt) {
  const originalIterator = db.iterator
  const cursors = []
  const reached = deferred()
  let releaseHeld
  let released = false
  const release = () => {
    released = true
    if (releaseHeld) {
      const invoke = releaseHeld
      releaseHeld = undefined
      invoke()
    }
  }
  db.iterator = function (options) {
    const cursor = originalIterator.call(this, options)
    const originalNext = cursor.next
    const originalEnd = cursor.end
    const state = { nextRequests: 0, callbacks: 0, endAttempts: 0, endCompletions: 0 }
    cursor.next = function (callback) {
      state.nextRequests++
      const invoke = () => originalNext.call(cursor, (error, key, value) => {
        state.callbacks++
        callback(error, key, value)
      })
      if (gateAt && state.nextRequests === gateAt && !released) {
        releaseHeld = invoke
        reached.resolve()
        return
      }
      return invoke()
    }
    cursor.end = function (callback) {
      state.endAttempts++
      return originalEnd.call(cursor, error => {
        if (!error) state.endCompletions++
        callback(error)
      })
    }
    cursors.push({
      state,
      restore() {
        cursor.next = originalNext
        cursor.end = originalEnd
      },
    })
    return cursor
  }
  return {
    cursors,
    reached: reached.promise,
    release,
    restore() {
      db.iterator = originalIterator
      for (const cursor of cursors) cursor.restore()
    },
  }
}

function checkLoadError(error, cause) {
  assert.equal(error.message, 'Wallet database loadData failed')
  assert.equal(error.operation, 'loadData')
  assert.equal(error.cause?.message, cause)
  return true
}

async function withStore(id, entries, gateAt, body, expectedLoadFailure) {
  const store = new LevelUtxoStore(path.join(fixtureRoot, id))
  const pending = []
  let seams
  let handles = []
  let failure
  let detail
  const track = promise => {
    pending.push(promise)
    promise.catch(() => {})
    return promise
  }
  try {
    await store.Open()
    const metadata = Object.getOwnPropertyDescriptor(store, 'openedMetadataDb').value
    handles = [store.db, metadata].map((db, idx) => {
      const originalClose = db.close
      const state = { role: idx === 0 ? 'outpoints' : 'metadata', attempts: 0, completed: 0 }
      db.close = async function (...args) {
        state.attempts++
        const value = await originalClose.apply(this, args)
        state.completed++
        return value
      }
      return { db, state, restore() { db.close = originalClose } }
    })
    await store.db.batch(entries.map(([key, value]) => ({
      type: 'put',
      key,
      value: typeof value === 'string' ? value : JSON.stringify(value),
    })))
    seams = instrumentIterator(store.db, gateAt)
    detail = await body(store, seams, track)
  } catch (error) {
    failure = error
  } finally {
    if (seams) seams.release()
    await Promise.allSettled(pending)
    try {
      if (expectedLoadFailure) {
        await assert.rejects(store.Close(), error => {
          assert.equal(error.outpointsClosed, true)
          assert.equal(error.metadataClosed, true)
          return checkLoadError(error.operationError, expectedLoadFailure)
        })
      } else {
        await store.Close()
      }
    } catch (error) {
      cleanupErrors.push({ id, message: error.message })
      if (!failure) failure = error
    }
    if (seams) seams.restore()
    for (const handle of handles) handle.restore()
    try {
      assert.equal(handles.length, 2)
      for (const handle of handles) {
        assert.equal(handle.state.attempts, 1)
        assert.equal(handle.state.completed, 1)
        assert.equal(handle.db.isClosed(), true)
      }
      assert.ok(seams && seams.cursors.length > 0)
      for (const cursor of seams.cursors) {
        assert.equal(cursor.state.endAttempts, 1)
        assert.equal(cursor.state.endCompletions, 1)
      }
    } catch (error) {
      cleanupErrors.push({ id, message: error.message })
      if (!failure) failure = error
    }
    sessions.push({
      id,
      handles: handles.map(handle => handle.state),
      cursors: seams ? seams.cursors.map(cursor => cursor.state) : [],
    })
  }
  if (failure) throw failure
  return detail
}

function inventory(root) {
  const files = []
  if (!root || !fs.existsSync(root)) return files
  const visit = directory => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const location = path.join(directory, item.name)
      assert.equal(item.isSymbolicLink(), false)
      if (item.isDirectory()) visit(location)
      else {
        assert.equal(item.isFile(), true)
        const bytes = fs.readFileSync(location)
        files.push({ path: path.relative(root, location).split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) })
      }
    }
  }
  visit(root)
  return files
}

async function main() {
  assert.equal(process.argv.length, 4, 'Pass absolute emitted class path and fresh fixture root')
  const modulePath = process.argv[2]
  fixtureRoot = process.argv[3]
  assert.ok(path.isAbsolute(modulePath))
  assert.ok(path.isAbsolute(fixtureRoot))
  assert.equal(fs.existsSync(fixtureRoot), false)
  const localRequire = createRequire(modulePath)
  LevelUtxoStore = localRequire(modulePath).LevelUtxoStore
  assert.equal(typeof LevelUtxoStore, 'function')
  const levelVersion = localRequire('level/package.json').version
  const leveldownVersion = localRequire('leveldown/package.json').version
  assert.equal(levelVersion, '7.0.1')
  assert.equal(leveldownVersion, '6.1.0')
  fs.mkdirSync(fixtureRoot, { recursive: true })

  const cases = [
    ['L01', async () => {
      const a = record('L01-A')
      const b = record('L01-B')
      return withStore('L01', [['00', a], ['01', b]], 0, async (store, seams, track) => {
        const cache = store.getUtxoMap()
        assert.equal(cache.size, 0)
        await track(store.loadData())
        assert.equal(store.getUtxoMap(), cache)
        assert.deepEqual(Array.from(cache), [['L01-A_0', a], ['L01-B_0', b]])
        return { normalTwoRecordLoad: true, cacheIdentityPreserved: true }
      })
    }],
    ['L02', async () => {
      const a = record('L02-A')
      const b = record('L02-B')
      return withStore('L02', [['00', a], ['01', b]], 2, async (store, seams, track) => {
        const cache = store.getUtxoMap()
        const retained = Object.freeze(record('L02-RETAINED'))
        const oldA = Object.freeze(record('L02-A', { satoshis: 9 }))
        cache.set('L02-RETAINED_0', retained)
        cache.set('L02-A_0', oldA)
        const before = snapshot(cache)
        const loading = track(store.loadData())
        await bounded(Promise.race([
          seams.reached,
          loading.then(() => { throw new Error('Load ended before gate') }),
        ]))
        assert.equal(seams.cursors[0].state.callbacks, 1)
        assert.equal(seams.cursors[0].state.nextRequests, 2)
        unchanged(store, cache, before)
        seams.release()
        await loading
        assert.equal(store.getUtxoMap(), cache)
        assert.equal(cache.get('L02-RETAINED_0'), retained)
        assert.deepEqual(cache.get('L02-A_0'), a)
        assert.notEqual(cache.get('L02-A_0'), oldA)
        assert.deepEqual(cache.get('L02-B_0'), b)
        assert.equal(cache.size, 3)
        return { noEarlyPublication: true, additiveMerge: true, replacementAfterCompletion: true }
      })
    }],
    ['L03', async () => {
      return withStore('L03', [['00', record('L03-GOOD')], ['01', '{']], 0, async (store, seams, track) => {
        const cache = store.getUtxoMap()
        cache.set('L03-KEEP_0', Object.freeze(record('L03-KEEP')))
        const before = snapshot(cache)
        await assert.rejects(track(store.loadData()), error =>
          checkLoadError(error, 'Invalid stored outpoint'))
        unchanged(store, cache, before)
        assert.equal(seams.cursors[0].state.callbacks, 2)
        return { expectedLateJsonFailure: true, cacheUnchanged: true }
      }, 'Invalid stored outpoint')
    }],
    ['L04', async () => {
      const missingId = { outputIndex: 0, privKey: 'PUBLIC-OPAQUE-NOT-A-KEY' }
      return withStore('L04', [['00', record('L04-GOOD')], ['01', missingId]], 0, async (store, seams, track) => {
        const cache = store.getUtxoMap()
        cache.set('L04-KEEP_0', Object.freeze(record('L04-KEEP')))
        const before = snapshot(cache)
        await assert.rejects(track(store.loadData()), error =>
          checkLoadError(error, 'Missing values'))
        unchanged(store, cache, before)
        assert.equal(seams.cursors[0].state.callbacks, 2)
        return { expectedLateIdFailure: true, cacheUnchanged: true }
      }, 'Missing values')
    }],
    ['L05', async () => {
      const normal = record('L05-NORMAL')
      const frozen = record('L05-FROZEN', { frozen: true })
      return withStore('L05', [['00', normal], ['01', frozen]], 0, async (store, seams, track) => {
        const cache = store.getUtxoMap()
        const retained = Object.freeze(record('L05-RETAINED'))
        const oldFrozen = Object.freeze(record('L05-FROZEN', { frozen: true, satoshis: 7 }))
        cache.set('L05-RETAINED_0', retained)
        cache.set('L05-NORMAL_0', Object.freeze(record('L05-NORMAL', { satoshis: 8 })))
        cache.set('L05-FROZEN_0', oldFrozen)
        const tombstones = Object.getOwnPropertyDescriptor(store, 'deletedUtxos').value
        assert.ok(tombstones instanceof Set)
        assert.equal(tombstones.size, 0)
        await track(store.loadData())
        assert.equal(store.getUtxoMap(), cache)
        assert.deepEqual(cache.get('L05-NORMAL_0'), normal)
        assert.equal(cache.get('L05-FROZEN_0'), oldFrozen)
        assert.equal(cache.get('L05-RETAINED_0'), retained)
        assert.equal(cache.size, 3)
        assert.equal(Object.getOwnPropertyDescriptor(store, 'deletedUtxos').value, tombstones)
        assert.equal(tombstones.size, 0)
        const onlyFrozen = []
        for await (const value of await store.frozenUtxosIter()) onlyFrozen.push(value)
        assert.deepEqual(onlyFrozen, [frozen])
        return { frozenSelectionPreserved: true, existingFrozenCacheRetained: true, emptyTombstoneSetIdentityPreserved: true, nonemptyTombstonesSeeded: false }
      })
    }],
  ]
  for (const [id, run] of cases) {
    try {
      const detail = await run()
      groups.push({ id, status: 'PASS', detail })
    } catch (error) {
      groups.push({ id, status: 'FAIL', error: { name: error.name, message: error.message } })
      break
    }
  }

  const expectedNative = path.join(path.dirname(localRequire.resolve('leveldown/package.json')), 'prebuilds', 'win32-x64', 'node.napi.node')
  const nativePaths = Object.keys(require.cache).filter(value => value.endsWith('.node'))
  assert.deepEqual(nativePaths, [expectedNative])
  const nativeBytes = fs.readFileSync(expectedNative)
  nativeLoad = { path: expectedNative, bytes: nativeBytes.length, sha256: sha256(nativeBytes), level: levelVersion, leveldown: leveldownVersion }
}

main().then(() => {
  const passed = groups.filter(group => group.status === 'PASS').length
  const failed = groups.filter(group => group.status === 'FAIL').length
  const unexecuted = ids.filter(id => !groups.some(group => group.id === id))
  const success = passed === 5 && failed === 0 && unexecuted.length === 0 && cleanupErrors.length === 0
  process.stdout.write(JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch,
    emittedModule: process.argv[2], fixtureRoot, groups, passed, failed, skipped: 0, unexecuted,
    sessions, cleanupErrors, nativeLoad, fixtures: inventory(fixtureRoot), success,
    limits: 'Public opaque records only; no wallet mutation/signing. Empty tombstone Set identity checked, nonempty tombstones not seeded. No concurrent mutations, crash/durability or whole-wallet claim.',
  }, null, 2) + '\n')
  process.exitCode = success ? 0 : 1
}).catch(error => {
  process.stdout.write(JSON.stringify({
    success: false, error: { name: error.name, message: error.message },
    groups, sessions, cleanupErrors, nativeLoad, fixtureRoot, fixtures: inventory(fixtureRoot),
  }, null, 2) + '\n')
  process.exitCode = 1
})
