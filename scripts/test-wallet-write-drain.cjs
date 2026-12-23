const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')

const groups = []
const contexts = []
const cleanupErrors = []
const unhandled = []
const ids = Array.from({ length: 12 }, (_, index) => 'W' + String(index + 1).padStart(2, '0'))
let LevelUtxoStore
let fixtureRoot
let nativeLoad
function sha256(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex') }
function value(txId, extra = {}) {
  return { address: 'PUBLIC-ADDRESS', privKey: 'PUBLIC-OPAQUE-NOT-A-KEY', satoshis: 1,
    txId, outputIndex: 0, type: 'public-fixture', ...extra }
}
function id(record) { return record.txId + '_' + record.outputIndex }
function reason(error) {
  return error instanceof Error ? { type: error.name, message: error.message } :
    { type: typeof error, value: error === undefined ? 'undefined' : error }
}
function deferred() {
  let resolve
  const promise = new Promise(done => { resolve = done })
  return { promise, resolve }
}
async function settle() {
  await new Promise(resolve => setImmediate(resolve))
  await new Promise(resolve => setImmediate(resolve))
}
async function bounded(promise) {
  let timer
  try {
    return await Promise.race([promise, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Observation gate timed out')), 3000)
    })])
  } finally { clearTimeout(timer) }
}
async function rejected(promise, check) {
  assert.ok(promise && typeof promise.then === 'function')
  try { await promise } catch (error) { if (check) check(error); return error }
  assert.fail('Expected rejection')
}
function operation(error, name, cause) {
  assert.equal(error.operationError.operation, name)
  assert.equal(error.operationError.cause, cause)
}
function snapshot(store) {
  const cache = store.getUtxoMap()
  return { cache, entries: Array.from(cache), json: JSON.stringify(Array.from(cache)) }
}
function unchanged(store, before) {
  assert.equal(store.getUtxoMap(), before.cache)
  assert.deepEqual(Array.from(before.cache.keys()), before.entries.map(([key]) => key))
  for (const [key, item] of before.entries) assert.equal(before.cache.get(key), item)
  assert.equal(JSON.stringify(Array.from(before.cache)), before.json)
}
async function absent(db, key) {
  await rejected(db.get(key), error => assert.equal(error.type, 'NotFoundError'))
}
function patch(context, object, key, make) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key)
  const original = object[key]
  object[key] = make(original)
  let restored = false
  const restore = () => {
    if (restored) return
    restored = true
    if (descriptor) Object.defineProperty(object, key, descriptor)
    else delete object[key]
    assert.equal(object[key], original)
  }
  context.restores.push(restore)
  return restore
}
function gate(context, object, key, predicate = () => true) {
  const entered = deferred()
  const release = deferred()
  let held = false
  context.releases.push(release.resolve)
  patch(context, object, key, original => function (...args) {
    if (!held && predicate(...args)) {
      held = true
      entered.resolve()
      return release.promise.then(() => original.apply(this, args))
    }
    return original.apply(this, args)
  })
  return { entered: entered.promise, release: release.resolve }
}
function makeContext(name, options) {
  const store = new LevelUtxoStore(path.join(fixtureRoot, name))
  const context = { name, store, handles: [], restores: [], ownershipRestores: [],
    releases: [], opens: [], events: [], cursors: [], expectedFailure: false, metadataSeen: 0 }
  contexts.push(context)
  for (const [property, role] of [['openedDb', 'outpoints'], ['openedMetadataDb', 'metadata']]) {
    const descriptor = Object.getOwnPropertyDescriptor(store, property)
    let current = store[property]
    Object.defineProperty(store, property, {
      configurable: true, enumerable: true,
      get() { return current },
      set(db) {
        current = db
        if (!db || context.handles.some(handle => handle.db === db)) return
        const state = { role, generation: context.handles.filter(handle => handle.role === role).length + 1,
          attempts: 0, completions: 0, nativeAttempts: 0, injectedFailures: 0, nativeErrors: [], closed: false }
        const original = db.close
        const closeDescriptor = Object.getOwnPropertyDescriptor(db, 'close')
        const handle = { db, role, state, fault: null }
        db.close = async function (...args) {
          state.attempts++
          context.events.push({ op: role + '.close', phase: 'attempt' })
          if (handle.fault && handle.fault.remaining > 0) {
            handle.fault.remaining--
            state.injectedFailures++
            throw handle.fault.cause
          }
          state.nativeAttempts++
          try {
            const result = await original.apply(this, args)
            state.completions++
            context.events.push({ op: role + '.close', phase: 'complete' })
            return result
          } catch (error) { state.nativeErrors.push(reason(error)); throw error }
        }
        handle.restore = () => {
          if (closeDescriptor) Object.defineProperty(db, 'close', closeDescriptor)
          else delete db.close
          assert.equal(db.close, original)
        }
        context.handles.push(handle)
        for (const method of ['put', 'del', 'clear']) {
          if (typeof db[method] !== 'function') continue
          patch(context, db, method, originalMethod => function (...args) {
            context.events.push({ op: role + '.' + method, phase: 'start', args })
            const result = originalMethod.apply(this, args)
            void Promise.resolve(result).then(
              () => context.events.push({ op: role + '.' + method, phase: 'complete', args }),
              error => context.events.push({ op: role + '.' + method, phase: 'reject', reason: reason(error) }),
            )
            return result
          })
        }
        if (options.onHandle) options.onHandle(context, role, db, handle)
      },
    })
    context.ownershipRestores.push(() => {
      if (descriptor) Object.defineProperty(store, property, { ...descriptor, value: current })
      else Object.defineProperty(store, property, { value: current, writable: true, configurable: true, enumerable: true })
    })
  }
  context.open = () => {
    const promise = store.Open()
    context.opens.push(promise)
    void promise.catch(() => undefined)
    return promise
  }
  context.handle = role => context.handles.filter(handle => handle.role === role).at(-1)
  return context
}
async function withStore(name, body, options = {}) {
  const context = makeContext(name, options)
  let failure
  let failed = false
  let detail
  try {
    if (options.open !== false) await context.open()
    detail = await body(context)
  } catch (error) { failed = true; failure = error }
  finally {
    for (const release of context.releases) release()
    await Promise.allSettled(context.opens)
    for (const restore of context.restores.slice().reverse()) restore()
    for (const handle of context.handles) handle.fault = null
    if (context.handles.some(handle => !handle.db.isClosed())) {
      try { await context.store.Close() }
      catch (error) {
        if (!context.expectedFailure) {
          cleanupErrors.push({ name, stage: 'Close', error: reason(error) })
          if (!failed) { failed = true; failure = error }
        }
      }
    }
    try {
      for (const handle of context.handles) {
        handle.state.closed = handle.db.isClosed()
        assert.equal(handle.state.closed, true)
        assert.equal(handle.state.nativeErrors.length, 0)
        handle.restore()
      }
      for (const restore of context.ownershipRestores) restore()
      await settle()
      assert.equal(unhandled.length, 0)
    } catch (error) {
      cleanupErrors.push({ name, stage: 'final verification', error: reason(error) })
      if (!failed) { failed = true; failure = error }
    }
  }
  if (failed) throw failure
  return detail
}
function iteratorSeam(context, options = {}) {
  const endEntered = deferred()
  const endRelease = deferred()
  context.releases.push(endRelease.resolve)
  patch(context, context.store.db, 'iterator', original => function (...args) {
    const cursor = original.apply(this, args)
    const state = { next: 0, nativeReads: 0, ends: 0, nativeEndCompletions: 0, injectedReadErrors: 0, injectedEndErrors: 0 }
    context.cursors.push(state)
    patch(context, cursor, 'next', originalNext => function (callback) {
      state.next++
      if (options.readErrorAt === state.next) {
        state.injectedReadErrors++
        queueMicrotask(() => callback(new Error('Synthetic iterator read error')))
        return
      }
      state.nativeReads++
      return originalNext.call(this, callback)
    })
    patch(context, cursor, 'end', originalEnd => function (callback) {
      state.ends++
      const invoke = () => originalEnd.call(cursor, error => {
        if (!error) state.nativeEndCompletions++
        context.events.push({ op: 'cursor.end', phase: 'complete' })
        if (!error && options.endError) {
          state.injectedEndErrors++
          callback(new Error('Synthetic post-native-end callback error'))
        } else callback(error)
      })
      if (options.gateEnd) {
        endEntered.resolve()
        void endRelease.promise.then(invoke)
        return
      }
      return invoke()
    })
    return cursor
  })
  return { endEntered: endEntered.promise, releaseEnd: endRelease.resolve }
}
const tests = [
  ['W01', 'FIFO mutations and reservations', async () => withStore('W01', async c => {
    const s = c.store
    const a = value('a')
    const replacement = value('a', { satoshis: 7 })
    const b = value('b')
    for (const result of [s.put(a), s.freezeById(id(a)), s.unfreezeById(id(a)),
      s.put(replacement), s.put(b), s.deleteById(id(b)), s.put(b)]) assert.equal(result, undefined)
    assert.equal(s.getById(id(a)), replacement)
    assert.equal(s.getById(id(b)), undefined)
    assert.equal(s.deletedUtxos.has(id(b)), true)
    assert.equal(c.events.filter(e => e.op.startsWith('outpoints.') && e.phase === 'start').length, 0)
    await s.flush()
    assert.deepEqual(JSON.parse(await s.db.get(id(a))), replacement)
    await absent(s.db, id(b))
    assert.deepEqual(c.events.filter(e => e.op.startsWith('outpoints.') && e.phase === 'start')
      .map(e => e.op), ['outpoints.put', 'outpoints.put', 'outpoints.put', 'outpoints.put', 'outpoints.put', 'outpoints.del'])
    return { writes: 5, deletions: 1, deletedReinsertionSuppressed: true }
  })],
  ['W02', 'Close drains accepted work and stops admission', async () => withStore('W02', async c => {
    const s = c.store
    const a = value('a')
    const b = value('b')
    const held = gate(c, s.db, 'put')
    s.put(a)
    s.put(b)
    await bounded(held.entered)
    const before = snapshot(s)
    const closing = s.Close()
    assert.equal(s.Close(), closing)
    for (const action of [() => s.put(value('late')), () => s.deleteById(id(a)),
      () => s.freezeById(id(a)), () => s.unfreezeById(id(a))]) assert.throws(action)
    await rejected(s.clear())
    await rejected(s.loadData())
    unchanged(s, before)
    assert.ok(c.handles.every(h => h.state.attempts === 0))
    held.release()
    await closing
    assert.equal(c.events.filter(e => e.op === 'outpoints.put' && e.phase === 'complete').length, 2)
    assert.ok(c.handles.every(h => h.state.completions === 1 && h.db.isClosed()))
    const firstClose = c.events.findIndex(e => e.phase === 'attempt')
    const lastPut = c.events.findLastIndex(e => e.op === 'outpoints.put' && e.phase === 'complete')
    assert.ok(firstClose > lastPut)
    return { concurrentClosePromiseIdentity: true, acceptedWritesCompleted: 2 }
  })],
  ['W03', 'Call-time serialization and reentrant deletion', async () => withStore('W03', async c => {
    const s = c.store
    const a = value('a')
    const held = gate(c, s.db, 'put')
    s.put(a)
    a.satoshis = 9
    s.freezeById(id(a))
    s.unfreezeById(id(a))
    assert.equal(s.getById(id(a)), a)
    await bounded(held.entered)
    held.release()
    await s.flush()
    const values = c.events.filter(e => e.op === 'outpoints.put' && e.phase === 'start')
      .map(e => JSON.parse(e.args[1]))
    assert.equal(values[0].satoshis, 1)
    assert.equal(values[1].satoshis, 9)
    assert.equal(values[1].frozen, true)
    assert.equal(values[2].frozen, false)
    assert.deepEqual(JSON.parse(await s.db.get(id(a))), values[2])
    const reentrant = value('reentrant')
    reentrant.toJSON = () => { s.deleteById(id(reentrant)); return value('reentrant') }
    assert.equal(s.put(reentrant), undefined)
    assert.equal(s.getById(id(reentrant)), undefined)
    await s.flush()
    await absent(s.db, id(reentrant))
    assert.equal(c.events.filter(e => e.op === 'outpoints.put' && e.phase === 'start').length, 3)
    return { callTimeSnapshots: 3, serializationReentrantReservationHonored: true }
  })],
  ['W04', 'Deletion rejection retains first null cause', async () => withStore('W04', async c => {
    const s = c.store
    const a = value('a')
    const b = value('b')
    s.put(a)
    await s.flush()
    patch(c, s.db, 'del', original => function (key, ...args) {
      return key === id(a) ? Promise.reject(null) : original.call(this, key, ...args)
    })
    c.expectedFailure = true
    assert.equal(s.deleteById(id(a)), undefined)
    assert.equal(s.put(b), undefined)
    await rejected(s.flush(), error => operation(error, 'delete', null))
    assert.equal(JSON.parse(await s.db.get(id(a))).txId, 'a')
    assert.equal(JSON.parse(await s.db.get(id(b))).txId, 'b')
    assert.equal(s.getById(id(a)), undefined)
    assert.equal(s.deletedUtxos.has(id(a)), true)
    assert.throws(() => s.put(value('late')))
    await rejected(s.Close(), error => {
      operation(error, 'delete', null)
      assert.equal(error.outpointsClosed, true)
      assert.equal(error.metadataClosed, true)
    })
    return { cause: 'null', optimisticDeletionRetained: true, laterAcceptedWriteCompleted: true }
  })],
  ['W05', 'Put rejection values and synchronous provider throw', async () => {
    const cases = [
      { name: 'undefined', cause: undefined }, { name: 'error', cause: new Error('First put rejection') },
      { name: 'false', cause: false }, { name: 'zero', cause: 0 },
      { name: 'sync', cause: new Error('Synchronous provider throw'), sync: true },
    ]
    for (const variant of cases) await withStore('W05-' + variant.name, async c => {
      const s = c.store
      const later = new Error('Second accepted failure')
      patch(c, s.db, 'put', original => function (key, ...args) {
        if (key === 'first_0') {
          if (variant.sync) throw variant.cause
          return Promise.reject(variant.cause)
        }
        if (key === 'second_0') return Promise.reject(later)
        return original.call(this, key, ...args)
      })
      c.expectedFailure = true
      s.put(value('first'))
      s.put(value('second'))
      s.put(value('third'))
      await rejected(s.flush(), error => operation(error, 'put', variant.cause))
      assert.equal(JSON.parse(await s.db.get('third_0')).txId, 'third')
      await rejected(s.Close(), error => operation(error, 'put', variant.cause))
    })
    return { variants: cases.map(item => item.name), firstCauseRetained: true }
  }],
  ['W06', 'Clear sequencing and explicit partial failures', async () => {
    await withStore('W06-normal', async c => {
      const s = c.store
      const held = gate(c, s.db, 'put')
      s.put(value('before'))
      const oldMap = s.getUtxoMap()
      const clearing = s.clear()
      assert.notEqual(s.getUtxoMap(), oldMap)
      s.put(value('after'))
      assert.equal(s.getById('before_0'), undefined)
      assert.equal(s.getById('after_0').txId, 'after')
      await bounded(held.entered)
      held.release()
      await clearing
      await s.flush()
      await absent(s.db, 'before_0')
      assert.equal(JSON.parse(await s.db.get('after_0')).txId, 'after')
      await absent(c.handle('metadata').db, 'schemaVersion')
      assert.deepEqual(c.events.filter(e => e.phase === 'start').map(e => e.op),
        ['metadata.put', 'outpoints.put', 'outpoints.clear', 'metadata.clear', 'outpoints.put'])
    })
    for (const role of ['outpoints', 'metadata']) await withStore('W06-' + role, async c => {
      const s = c.store
      s.put(value('before'))
      await s.flush()
      const failure = new Error('Injected ' + role + ' clear failure')
      patch(c, c.handle(role).db, 'clear', () => () => Promise.reject(failure))
      c.expectedFailure = true
      const clearing = s.clear()
      s.put(value('after'))
      await settle()
      await rejected(s.flush(), error => operation(error, 'clear', failure))
      await rejected(clearing, error => { assert.equal(error.operation, 'clear'); assert.equal(error.cause, failure) })
      assert.equal(JSON.parse(await s.db.get('after_0')).txId, 'after')
      assert.equal(s.getById('before_0'), undefined)
      if (role === 'outpoints') {
        assert.equal(JSON.parse(await s.db.get('before_0')).txId, 'before')
        assert.equal(c.events.filter(e => e.op === 'metadata.clear' && e.phase === 'start').length, 0)
      } else await absent(s.db, 'before_0')
      assert.equal(await c.handle('metadata').db.get('schemaVersion'), '1')
      await rejected(s.Close(), error => operation(error, 'clear', failure))
    })
    return { normalOrder: true, partialFailureVariants: ['outpoints', 'metadata'], noRollbackClaim: true }
  }],
  ['W07', 'Independent cleanup errors and retained-handle retry', async () => {
    for (const both of [false, true]) await withStore('W07-' + both, async c => {
      const s = c.store
      const writeFailure = new Error('Accepted write failed before cleanup')
      const outFailure = both ? null : undefined
      const metaFailure = new Error('Metadata cleanup failed')
      patch(c, s.db, 'put', () => () => Promise.reject(writeFailure))
      c.expectedFailure = true
      c.handle('outpoints').fault = { remaining: 1, cause: outFailure }
      if (both) c.handle('metadata').fault = { remaining: 1, cause: metaFailure }
      s.put(value('first'))
      const first = await rejected(s.Close(), error => {
        operation(error, 'put', writeFailure)
        assert.equal(error.outpointsCloseError.cause, outFailure)
        assert.equal(error.metadataClosed, !both)
        assert.equal(error.outpointsClosed, false)
        if (both) assert.equal(error.metadataCloseError.cause, metaFailure)
      })
      const secondFailure = new Error('Later cleanup failure must not replace first')
      c.handle('outpoints').fault = { remaining: 1, cause: secondFailure }
      await rejected(s.Close(), error => {
        assert.equal(error.outpointsCloseError, first.outpointsCloseError)
        assert.equal(error.metadataClosed, true)
        assert.equal(error.outpointsClosed, false)
      })
      await rejected(s.Close(), error => {
        operation(error, 'put', writeFailure)
        assert.equal(error.outpointsCloseError, first.outpointsCloseError)
        assert.equal(error.outpointsClosed, true)
        assert.equal(error.metadataClosed, true)
      })
      assert.equal(c.handle('metadata').state.attempts, both ? 2 : 1)
      assert.equal(c.handle('outpoints').state.attempts, 3)
      assert.equal(c.handle('outpoints').state.completions, 1)
      await rejected(s.Open())
      assert.throws(() => s.put(value('late')))
    })
    return { variants: 2, onlyOwnedHandlesRetried: true, errorsRemainAfterPhysicalRelease: true }
  }],
  ['W08', 'Clean same-instance reopen preserves cache and reservations', async () => withStore('W08', async c => {
    const s = c.store
    s.put(value('a'))
    s.deleteById('b_0')
    await s.flush()
    const cache = s.getUtxoMap()
    const deleted = s.deletedUtxos
    await s.Close()
    await s.Close()
    await c.open()
    assert.equal(s.getUtxoMap(), cache)
    assert.equal(s.deletedUtxos, deleted)
    assert.equal(s.getById('a_0').txId, 'a')
    s.put(value('b'))
    await s.flush()
    await absent(s.db, 'b_0')
    await s.clear()
    assert.notEqual(s.getUtxoMap(), cache)
    assert.notEqual(s.deletedUtxos, deleted)
    s.put(value('b'))
    await s.flush()
    assert.equal(JSON.parse(await s.db.get('b_0')).txId, 'b')
    return { generations: 2, explicitClearResetsReservations: true }
  })],
  ['W09', 'Load publication orders behind writes and before Close', async () => withStore('W09', async c => {
    const s = c.store
    await s.db.put('x_0', JSON.stringify(value('x')))
    await s.db.put('f_0', JSON.stringify(value('f', { frozen: true, satoshis: 8 })))
    const retained = value('retained')
    const frozen = value('f', { frozen: true, satoshis: 2 })
    s.getUtxoMap().set(id(retained), retained)
    s.getUtxoMap().set(id(frozen), frozen)
    const held = gate(c, s.db, 'put')
    const iterator = iteratorSeam(c, { gateEnd: true })
    s.put(value('a'))
    const before = snapshot(s)
    const loading = s.loadData()
    for (const action of [() => s.put(value('late')), () => s.deleteById('a_0'),
      () => s.freezeById('a_0'), () => s.unfreezeById('a_0')]) assert.throws(action)
    await rejected(s.clear())
    await rejected(s.loadData())
    unchanged(s, before)
    await bounded(held.entered)
    held.release()
    await bounded(iterator.endEntered)
    unchanged(s, before)
    const closing = s.Close()
    assert.ok(c.handles.every(h => h.state.attempts === 0))
    iterator.releaseEnd()
    await loading
    await closing
    assert.equal(s.getUtxoMap(), before.cache)
    assert.equal(s.getById('x_0').txId, 'x')
    assert.equal(s.getById('retained_0'), retained)
    assert.equal(s.getById('f_0'), frozen)
    const end = c.events.findIndex(e => e.op === 'cursor.end')
    const close = c.events.findIndex(e => e.phase === 'attempt')
    assert.ok(end >= 0 && close > end)
    return { stagedPublication: true, frozenAndAdditiveCachePreserved: true, closeAfterNativeCursorEnd: true }
  })],
  ['W10', 'Failed loads do not publish partial cache', async () => {
    for (const variant of ['json', 'read', 'end', 'prior']) await withStore('W10-' + variant, async c => {
      const s = c.store
      const retained = value('retained')
      s.getUtxoMap().set(id(retained), retained)
      await s.db.put('a_0', JSON.stringify(value('a')))
      if (variant === 'json') await s.db.put('z_0', '{')
      const options = variant === 'read' ? { readErrorAt: 2 } : variant === 'end' ? { endError: true } : {}
      iteratorSeam(c, options)
      const priorFailure = new Error('Prior write failed')
      if (variant === 'prior') {
        patch(c, s.db, 'put', () => () => Promise.reject(priorFailure))
        s.put(value('prior'))
      }
      const before = snapshot(s)
      c.expectedFailure = true
      await rejected(s.loadData(), error => assert.equal(error.operation, 'loadData'))
      unchanged(s, before)
      await rejected(s.flush(), error => {
        assert.equal(error.operationError.operation, variant === 'prior' ? 'put' : 'loadData')
        if (variant === 'prior') assert.equal(error.operationError.cause, priorFailure)
      })
      if (variant === 'prior') assert.equal(c.cursors.length, 0)
      else assert.equal(c.cursors[0].nativeEndCompletions, 1)
      if (variant === 'end') assert.equal(c.cursors[0].injectedEndErrors, 1)
      await rejected(s.Close())
    })
    return { variants: ['malformed JSON', 'injected read error', 'injected post-native-end callback error', 'prior write failure'] }
  }],
  ['W11', 'Admission, serialization and ignored promises', async () => {
    await withStore('W11-admission', async c => {
      const s = c.store
      for (const action of [() => s.put(value('a')), () => s.deleteById('a_0'),
        () => s.freezeById('a_0'), () => s.unfreezeById('a_0')]) assert.throws(action)
      await rejected(s.clear())
      await rejected(s.loadData())
      await s.flush()
      await s.Close()
      await c.open()
      const circular = value('circular')
      circular.self = circular
      assert.throws(() => s.put(circular), TypeError)
      assert.throws(() => s.put(value('undefined', { toJSON: () => undefined })))
      assert.equal(s.getUtxoMap().size, 0)
      await s.flush()
      const existing = value('existing')
      s.put(existing)
      await s.flush()
      existing.toJSON = () => undefined
      assert.throws(() => s.freezeById(id(existing)))
      assert.equal(existing.frozen, true)
      assert.throws(() => s.unfreezeById(id(existing)))
      assert.equal(existing.frozen, false)
      assert.equal(s.getById(id(existing)), existing)
      await s.flush()
    }, { open: false })
    await withStore('W11-ignored', async c => {
      const s = c.store
      c.expectedFailure = true
      patch(c, s.db, 'put', () => () => Promise.reject(undefined))
      s.put(value('bad'))
      await rejected(s.flush())
      void s.clear()
      void s.loadData()
      void s.flush()
      void s.Close()
      await rejected(s.Close())
      await settle()
      assert.equal(unhandled.length, 0)
    })
    return { beforeOpenAdmission: 'refused', serializationSynchronous: true,
      freezeFlagOnSerializationFailure: 'preserved historical behavior', ignoredPromiseUnhandledRejections: 0 }
  }],
  ['W12', 'Open failure cleanup and pending-open boundary', async () => {
    for (const method of ['get', 'put']) await withStore('W12-' + method, async c => {
      const cause = method === 'get' ? null : undefined
      await rejected(c.open(), error => assert.equal(error, cause))
      assert.ok(c.handles.every(h => h.db.isClosed()))
      await c.open()
      c.store.put(value('after-reopen'))
      await c.store.flush()
    }, { open: false, onHandle(c, role, db, handle) {
      if (role === 'metadata' && handle.state.generation === 1) {
        patch(c, db, method, () => () => Promise.reject(method === 'get' ? null : undefined))
      }
    } })
    const readGate = deferred()
    await withStore('W12-pending', async c => {
      const opening = c.open()
      const held = await bounded(readGate.promise)
      await bounded(held.entered)
      for (const action of [() => c.store.put(value('late')), () => c.store.deleteById('late_0')]) assert.throws(action)
      await rejected(c.store.clear())
      await rejected(c.store.loadData())
      await rejected(c.store.flush())
      await rejected(c.store.Close(), error => assert.match(error.message, /Await Open/))
      assert.ok(c.handles.every(h => h.state.attempts === 0))
      held.release()
      await opening
      c.store.put(value('ready'))
      await c.store.flush()
    }, { open: false, onHandle(c, role, db) {
      if (role === 'metadata') readGate.resolve(gate(c, db, 'get'))
    } })
    const cleanupFailure = new Error('Opening cleanup failed')
    await withStore('W12-cleanup', async c => {
      c.expectedFailure = true
      await rejected(c.open(), error => {
        assert.equal(error.cause, undefined)
        assert.equal(error.cleanupError.outpointsCloseError.cause, cleanupFailure)
        assert.equal(error.cleanupError.metadataClosed, true)
      })
      await rejected(c.store.Close(), error => {
        assert.equal(error.outpointsCloseError.cause, cleanupFailure)
        assert.equal(error.outpointsClosed, true)
        assert.equal(error.metadataClosed, true)
      })
      await rejected(c.store.Open())
    }, { open: false, onHandle(c, role, db, handle) {
      if (role === 'outpoints') handle.fault = { remaining: 1, cause: cleanupFailure }
      if (role === 'metadata') patch(c, db, 'get', () => () => Promise.reject(undefined))
    } })
    return { readNullAndWriteUndefinedPreserved: true, cleanFailedOpenCanReopen: true,
      pendingOpenCloseRefused: true, cleanupFailureRemainsSealed: true }
  }],
]

function inventory(root) {
  const files = []
  function visit(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(directory, entry.name)
      assert.equal(fs.lstatSync(full).isSymbolicLink(), false)
      if (entry.isDirectory()) visit(full)
      else {
        assert.equal(entry.isFile(), true)
        const bytes = fs.readFileSync(full)
        files.push({ relative: path.relative(root, full).split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) })
      }
    }
  }
  if (root && fs.existsSync(root)) visit(root)
  return files
}
function onUnhandled(error) { unhandled.push(reason(error)) }
async function main() {
  assert.equal(process.argv.length, 4)
  const modulePath = process.argv[2]
  fixtureRoot = process.argv[3]
  assert.equal(path.isAbsolute(modulePath), true)
  assert.equal(path.isAbsolute(fixtureRoot), true)
  assert.equal(fs.existsSync(fixtureRoot), false)
  fs.mkdirSync(fixtureRoot)
  const actualRequire = createRequire(modulePath)
  const levelVersion = actualRequire('level/package.json').version
  const leveldownVersion = actualRequire('leveldown/package.json').version
  assert.equal(levelVersion, '7.0.1')
  assert.equal(leveldownVersion, '6.1.0')
  LevelUtxoStore = actualRequire(modulePath).LevelUtxoStore
  process.on('unhandledRejection', onUnhandled)
  try {
    for (const [caseId, title, execute] of tests) {
      const startedUtc = new Date().toISOString()
      try {
        const detail = await execute()
        groups.push({ id: caseId, title, status: 'PASS', startedUtc, endedUtc: new Date().toISOString(), detail })
      } catch (error) {
        groups.push({ id: caseId, title, status: 'FAIL', startedUtc, endedUtc: new Date().toISOString(),
          error: reason(error), stack: error instanceof Error ? error.stack : null })
        break
      }
    }
    await settle()
    const nativeModules = Object.keys(require.cache).filter(filename => filename.endsWith('.node'))
    assert.equal(nativeModules.length, 1)
    assert.match(nativeModules[0].replaceAll('\\', '/'), /\/leveldown\/prebuilds\/win32-x64\/node\.napi\.node$/)
    const nativeBytes = fs.readFileSync(nativeModules[0])
    nativeLoad = { path: nativeModules[0], bytes: nativeBytes.length, sha256: sha256(nativeBytes) }
    assert.equal(nativeLoad.sha256, 'de3ebd6867629d847da8e004e21e5eea5a54f792eb3cf4e8d99a06757a2a138d')
    const passed = groups.filter(group => group.status === 'PASS').length
    const failed = groups.filter(group => group.status === 'FAIL').length
    const unexecuted = ids.filter(caseId => !groups.some(group => group.id === caseId))
    const success = passed === 12 && failed === 0 && unexecuted.length === 0 &&
      cleanupErrors.length === 0 && unhandled.length === 0 &&
      contexts.every(c => c.handles.every(h => h.state.closed && h.state.nativeErrors.length === 0))
    const report = { success, node: process.version, platform: process.platform, architecture: process.arch,
      levelVersion, leveldownVersion, nativeLoad, passed, failed, skipped: 0, unexecuted, groups,
      unhandledRejections: unhandled, cleanupErrors,
      contexts: contexts.map(c => ({ name: c.name, expectedFailure: c.expectedFailure,
        handles: c.handles.map(h => h.state), cursors: c.cursors, events: c.events })),
      fixtureRoot, fixtures: inventory(fixtureRoot),
      limits: 'Controlled per-owned-handle fault seams around actual provider operations; not OS disk failures, power-loss, wallet funds, custody, whole app or GUI evidence.' }
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
    process.exitCode = success ? 0 : 1
  } finally { process.removeListener('unhandledRejection', onUnhandled) }
}
main().catch(error => {
  process.stdout.write(JSON.stringify({ success: false, fatal: reason(error),
    stack: error instanceof Error ? error.stack : null, groups, unhandledRejections: unhandled, cleanupErrors,
    contexts: contexts.map(c => ({ name: c.name, handles: c.handles.map(h => h.state), cursors: c.cursors })),
    nativeLoad, fixtureRoot, fixtures: inventory(fixtureRoot) }, null, 2) + '\n')
  process.exitCode = 1
})
