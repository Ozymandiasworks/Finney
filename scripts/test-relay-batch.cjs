'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const { performance } = require('node:perf_hooks')

function deferred() {
  let resolve
  let reject
  const promise = new Promise((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function nextTurn() {
  return new Promise(resolve => setImmediate(resolve))
}

function observe(promise) {
  const state = { settled: false }
  state.done = promise.then(
    value => {
      state.settled = true
      return { status: 'fulfilled', value }
    },
    reason => {
      state.settled = true
      return { status: 'rejected', reason }
    },
  )
  return state
}

const expected = ['B01', 'B02', 'B03', 'B04', 'B05', 'B06', 'B07', 'B08', 'B09', 'B10']
const groups = []
let complete = false

async function group(id, run) {
  const start = performance.now()
  try {
    const evidence = await run()
    groups.push({ id, status: 'PASS', elapsedMs: performance.now() - start, evidence })
  } catch (error) {
    groups.push({
      id, status: 'FAIL', elapsedMs: performance.now() - start,
      error: { name: error && error.name, message: String(error && error.message || error) },
    })
    throw error
  }
}

async function run() {
  const modulePath = process.argv[2]
  assert.equal(process.argv.length, 3, 'Pass exactly one absolute emitted module path')
  assert.ok(modulePath && path.isAbsolute(modulePath), 'Emitted module path must be absolute')
  const { pAll } = require(modulePath)
  assert.equal(typeof pAll, 'function')

  await group('B01', async () => {
    const gates = Array.from({ length: 4 }, deferred)
    const started = []
    let active = 0
    let peak = 0
    const result = observe(pAll([0, 1, 2, 3], async item => {
      started.push(item)
      active++
      peak = Math.max(peak, active)
      try {
        await gates[item].promise
        return item * 10
      } finally {
        active--
      }
    }, 2))
    try {
      assert.deepEqual(started, [0, 1])
      assert.equal(active, 2)
      gates[1].resolve()
      await nextTurn()
      assert.deepEqual(started, [0, 1, 2])
      assert.equal(active, 2)
      gates[2].resolve()
      await nextTurn()
      assert.deepEqual(started, [0, 1, 2, 3])
      assert.equal(active, 2)
      gates[3].resolve()
      await nextTurn()
      assert.equal(result.settled, false)
      gates[0].resolve()
      assert.deepEqual(await result.done, { status: 'fulfilled', value: [0, 10, 20, 30] })
      assert.equal(active, 0)
      assert.equal(peak, 2)
      return { peakConcurrency: peak, inputOrderRetainedDespiteOutOfOrderCompletion: true }
    } finally {
      gates.forEach(gate => gate.resolve())
      await result.done
    }
  })

  await group('B02', async () => {
    let calls = 0
    for (const concurrency of [1, 5, 17]) {
      assert.deepEqual(await pAll([], async () => { calls++ }, concurrency), [])
    }
    assert.equal(calls, 0)
    return { validConcurrencyCases: 3, emptyResults: true, callbackCalls: calls }
  })

  await group('B03', async () => {
    const fail = deferred()
    const held = deferred()
    const firstError = new Error('Expected first batch failure')
    const started = []
    let heldFinished = false
    const result = observe(pAll([0, 1, 2, 3], async item => {
      started.push(item)
      if (item === 0) return fail.promise
      if (item === 1) {
        await held.promise
        heldFinished = true
      }
      return item
    }, 2))
    try {
      assert.deepEqual(started, [0, 1])
      fail.reject(firstError)
      await nextTurn()
      assert.equal(result.settled, false)
      assert.equal(heldFinished, false)
      assert.deepEqual(started, [0, 1])
      held.resolve()
      const outcome = await result.done
      assert.equal(outcome.status, 'rejected')
      assert.equal(outcome.reason, firstError)
      assert.equal(heldFinished, true)
      assert.deepEqual(started, [0, 1])
      return { waitedForHeldCallback: true, noAdmissionAfterObservedFailure: true, exactErrorIdentity: true }
    } finally {
      fail.resolve()
      held.resolve()
      await result.done
    }
  })

  await group('B04', async () => {
    const gates = [deferred(), deferred()]
    const firstObserved = { publicMarker: 'index-one-fails-first' }
    const laterError = new Error('Expected later failure')
    const started = []
    const result = observe(pAll([0, 1, 2], item => {
      started.push(item)
      return gates[item].promise
    }, 2))
    try {
      gates[1].reject(firstObserved)
      await nextTurn()
      assert.equal(result.settled, false)
      assert.deepEqual(started, [0, 1])
      gates[0].reject(laterError)
      const outcome = await result.done
      assert.equal(outcome.status, 'rejected')
      assert.equal(outcome.reason, firstObserved)
      assert.deepEqual(started, [0, 1])
      await nextTurn()
      return { firstObservedNotLowestIndex: true, laterRejectionDrained: true, exactFirstValuePreserved: true }
    } finally {
      gates.forEach(gate => gate.resolve())
      await result.done
    }
  })

  await group('B05', async () => {
    for (const value of [undefined, null]) {
      const fail = deferred()
      const held = deferred()
      const started = []
      const result = observe(pAll([0, 1, 2], item => {
        started.push(item)
        return item === 0 ? fail.promise : held.promise
      }, 2))
      try {
        fail.reject(value)
        await nextTurn()
        assert.equal(result.settled, false)
        assert.deepEqual(started, [0, 1])
        held.resolve('held-finished')
        const outcome = await result.done
        assert.equal(outcome.status, 'rejected')
        assert.equal(outcome.reason, value)
        assert.deepEqual(started, [0, 1])
      } finally {
        fail.resolve()
        held.resolve()
        await result.done
      }
    }
    return { exactUndefinedAndNullRejections: true, bothDrainedHeldWork: true }
  })

  await group('B06', async () => {
    const error = new Error('Expected synchronous callback throw')
    const started = []
    const result = observe(pAll([0, 1, 2], item => {
      started.push(item)
      throw error
    }, 3))
    const outcome = await result.done
    assert.equal(outcome.status, 'rejected')
    assert.equal(outcome.reason, error)
    assert.deepEqual(started, [0])
    return { synchronousThrowPreserved: true, laterCallbacksNotStarted: true }
  })

  await group('B07', async () => {
    const items = ['first', 'second', 'third']
    const received = []
    const result = await pAll(items, async item => {
      received.push(item)
      if (item === 'first') {
        items[1] = 'substituted'
        items.length = 1
        items.push('appended')
      }
      return item.toUpperCase()
    }, 1)
    assert.deepEqual(items, ['first', 'appended'])
    assert.deepEqual(received, ['first', 'second', 'third'])
    assert.deepEqual(result, ['FIRST', 'SECOND', 'THIRD'])
    return { originalArrayMutated: true, selectedValuesAndLengthPreserved: true, snapshotIsShallow: true }
  })

  await group('B08', async () => {
    const invalid = [0, -1, 1.5, NaN, Infinity, -Infinity, '2', null]
    let calls = 0
    for (const concurrency of invalid) {
      for (const input of [[], [1]]) {
        const result = await observe(pAll(input, async () => { calls++ }, concurrency)).done
        assert.equal(result.status, 'rejected')
        assert.ok(result.reason instanceof RangeError)
      }
    }
    assert.equal(calls, 0)
    return { invalidConcurrencyValues: invalid.length, emptyAndNonemptyCases: 16, callbackCalls: calls }
  })

  await group('B09', async () => {
    const gates = Array.from({ length: 6 }, deferred)
    const started = []
    const result = observe(pAll([0, 1, 2, 3, 4, 5], async item => {
      started.push(item)
      await gates[item].promise
      return item
    }))
    try {
      assert.deepEqual(started, [0, 1, 2, 3, 4])
      gates[0].resolve()
      await nextTurn()
      assert.deepEqual(started, [0, 1, 2, 3, 4, 5])
      gates.forEach(gate => gate.resolve())
      assert.deepEqual(await result.done, { status: 'fulfilled', value: [0, 1, 2, 3, 4, 5] })
      const smallCalls = []
      assert.deepEqual(await pAll([7, 8], async item => {
        smallCalls.push(item)
        return item
      }, 17), [7, 8])
      assert.deepEqual(smallCalls, [7, 8])
      return { defaultConcurrency: 5, concurrencyAboveItemCount: 17, eachSelectedItemCalledOnce: true }
    } finally {
      gates.forEach(gate => gate.resolve())
      await result.done
    }
  })

  await group('B10', async () => {
    const result = await pAll([undefined, null, false, 0], async value => value, 2)
    assert.deepEqual(result, [undefined, null, false, 0])
    return { successfulFalsyValuesAreNotErrors: true, orderedResults: true }
  })
}

process.once('beforeExit', () => {
  if (!complete) {
    console.error('Batch regression did not reach its completion record')
    process.exitCode = 1
  }
})

run().then(
  () => finish(),
  error => finish(error),
)

function finish(error) {
  const unexecuted = expected.filter(id => !groups.some(group => group.id === id))
  const passed = groups.filter(group => group.status === 'PASS').length
  const failed = groups.filter(group => group.status === 'FAIL').length
  const success = !error && passed === expected.length && failed === 0 && unexecuted.length === 0
  const report = {
    node: process.version, platform: process.platform, arch: process.arch,
    emittedModule: process.argv[2], groups, passed, failed, skipped: 0, unexecuted, success,
    fatalError: error ? { name: error.name, message: String(error.message || error) } : null,
    limits: 'Pure compiled async helper; no full relay integration, native database, rollback, callback cancellation or application acceptance',
  }
  complete = true
  console.log(JSON.stringify(report, null, 2))
  process.exitCode = success ? 0 : 1
}
