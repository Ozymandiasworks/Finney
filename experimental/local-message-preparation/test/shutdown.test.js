'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createShutdown } = require('../app/shutdown')

function deferred() {
  let resolve, reject
  const promise = new Promise((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

function child(endpoint, pid, overrides = {}) {
  return { endpoint, pid, shutdownAcknowledged: true, exitObserved: true,
    exitCode: 0, signal: null, terminationRequested: false, terminationAccepted: null, ...overrides }
}

function normal() {
  return { ok: true, failure: null, children: [child('client-a', 1001), child('client-b', 1002)],
    unobservedDirectChildren: 0, descendantControl: 'not-established' }
}

test('close seals synchronously, shares one promise and awaits lifecycle plus reporting before exit', async () => {
  const lifecycle = deferred()
  const reporting = deferred()
  const events = []
  let shutdown
  shutdown = createShutdown({
    closeAdmission() { events.push('seal'); assert.equal(shutdown.isClosing(), true); return lifecycle.promise },
    report(result) { events.push(result); assert.equal(shutdown.mayExit(), false); return reporting.promise },
    finish(result) { events.push(result); assert.equal(shutdown.mayExit(), true) },
  })
  assert.equal(shutdown.isClosing(), false)
  const closing = shutdown.begin()
  assert.deepEqual(events, ['seal'])
  assert.equal(shutdown.begin(), closing)
  assert.equal(shutdown.mayExit(), false)
  lifecycle.resolve(normal())
  await Promise.resolve(); await Promise.resolve(); await Promise.resolve()
  assert.equal(events.length, 2)
  assert.equal(events[1].cleanup.children.every(item => item.exitObserved), true)
  assert.equal(shutdown.mayExit(), false)
  reporting.resolve()
  assert.equal((await closing).ok, true)
  assert.deepEqual(events[2], { ok: true })
})

test('shutdown acknowledgment alone cannot become a normal exit', async () => {
  const supplied = normal()
  supplied.children[1] = child('client-b', 1002, { exitObserved: false, exitCode: null })
  supplied.unobservedDirectChildren = 1
  const events = []
  const shutdown = createShutdown({ closeAdmission: () => supplied,
    report: result => events.push(result), finish: result => events.push(result) })
  const result = await shutdown.begin()
  assert.equal(result.ok, false)
  assert.equal(result.cleanup.failure, 'CLEANUP_UNCONFIRMED')
  assert.equal(result.cleanup.children[1].shutdownAcknowledged, true)
  assert.equal(result.cleanup.children[1].exitObserved, false)
  assert.equal(result.cleanup.unobservedDirectChildren, 1)
  assert.deepEqual(events[1], { ok: false })
})

test('fault cleanup preserves forced termination and observed versus unobserved exit evidence', async () => {
  const supplied = { ok: false, failure: 'EXIT_TIMEOUT', children: [
    child('client-a', 1001),
    child('client-b', 1002, { exitObserved: false, exitCode: null,
      terminationRequested: true, terminationAccepted: true }),
  ], unobservedDirectChildren: 1, descendantControl: 'not-established' }
  const shutdown = createShutdown({ closeAdmission: () => supplied, report() {}, finish() {} })
  const result = await shutdown.begin()
  assert.equal(result.ok, false)
  assert.deepEqual(result.cleanup, supplied)
  assert.notEqual(result.cleanup, supplied)
  assert.equal(Object.isFrozen(result.cleanup.children[1]), true)
})

test('a fault during pending close escalates once without repeating cleanup', async () => {
  const lifecycle = deferred()
  let closes = 0, reports = 0, finishes = 0
  const shutdown = createShutdown({ closeAdmission() { closes++; return lifecycle.promise },
    report(result) { reports++; assert.equal(result.ok, false) },
    finish(result) { finishes++; assert.equal(result.ok, false) } })
  const closing = shutdown.begin()
  assert.equal(shutdown.begin(true), closing)
  lifecycle.resolve(normal())
  const result = await closing
  assert.equal(result.ok, false)
  assert.equal(result.cleanup.ok, true)
  assert.deepEqual([closes, reports, finishes], [1, 1, 1])
})

test('rejection, malformed evidence and raw fields produce bounded unknown cleanup without leakage', async () => {
  for (const closeAdmission of [
    () => Promise.reject(new Error('PRIVATE KEY OR TEXT')),
    () => { throw new Error('PRIVATE KEY OR TEXT') },
    () => ({ ...normal(), plaintext: 'PRIVATE KEY OR TEXT' }),
    () => ({ ...normal(), children: [{ ...child('client-a', 1001), privateKey: 'PRIVATE KEY OR TEXT' }] }),
    () => ({ ...normal(), children: new Array(2) }),
  ]) {
    let logged
    const shutdown = createShutdown({ closeAdmission, report: result => { logged = result },
      finish: result => assert.equal(result.ok, false) })
    const result = await shutdown.begin()
    assert.equal(result.ok, false)
    assert.equal(result.cleanup.failure, 'CLEANUP_UNCONFIRMED')
    assert.equal(result.cleanup.children, null)
    assert.equal(result.cleanup.unobservedDirectChildren, null)
    assert.equal(JSON.stringify(logged).includes('PRIVATE'), false)
  }
})

test('normal completion requires two known distinct child PIDs or no launch', async () => {
  for (const pid of [null, 1001]) {
    const supplied = normal()
    supplied.children[1].pid = pid
    const shutdown = createShutdown({ closeAdmission: () => supplied, report() {}, finish() {} })
    assert.equal((await shutdown.begin()).ok, false)
  }
})

test('reporting failure forces a failed exit while preserving valid child observations', async () => {
  let reported = 0, finished = 0
  const shutdown = createShutdown({ closeAdmission: () => normal(),
    report() { reported++; throw new Error('PRIVATE ERROR') },
    finish(result) { finished++; assert.equal(result.ok, false) } })
  const result = await shutdown.begin()
  assert.equal(result.ok, false)
  assert.equal(result.cleanup.children.length, 2)
  assert.equal(result.cleanup.unobservedDirectChildren, 0)
  assert.deepEqual([reported, finished], [1, 1])
})

test('close before any launch reports the genuine empty ownership inventory', async () => {
  const empty = { ok: true, failure: null, children: [],
    unobservedDirectChildren: 0, descendantControl: 'not-established' }
  const shutdown = createShutdown({ closeAdmission: () => empty, report() {}, finish() {} })
  assert.deepEqual((await shutdown.begin()).cleanup, empty)
})
