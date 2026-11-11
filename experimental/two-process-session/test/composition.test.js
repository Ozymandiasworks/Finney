'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { EventEmitter } = require('node:events')
const { createCoordinator } = require('../coordinator')
const { createWorker } = require('../worker')
const { parseRequest, parseResponse } = require('../protocol')
const { Clock } = require('./coordinator-helpers')
const { bundle } = require('./worker-helpers')

// Exercise the real coordinator/worker seam together. All channels, endpoints,
// ciphertext and exit events below are doubles, not real processes or encryption.
test('real coordinator and two real workers compose through in-memory channels without extra wire fields', async () => {
  const clock = new Clock()
  const requests = []
  const responses = []
  const endpoints = []
  const opaquePackets = new Map()
  let serial = 0
  const coordinator = createCoordinator({ run: 'f'.repeat(32),
    setTimer: clock.set, clearTimer: clock.clear,
    spawnChild(label) {
      const parentSide = new EventEmitter()
      const childSide = new EventEmitter()
      const pid = label === 'client-a' ? 222221 : 222222
      parentSide.pid = pid
      parentSide.connected = childSide.connected = true
      let exited = false
      function exit(code, signal) {
        if (exited) return
        exited = true
        parentSide.connected = childSide.connected = false
        parentSide.emit('disconnect')
        childSide.emit('disconnect')
        parentSide.emit('exit', code, signal)
      }
      parentSide.send = (wire, callback) => {
        requests.push(parseRequest(wire))
        queueMicrotask(() => { callback(null); childSide.emit('message', wire) })
        return true
      }
      childSide.send = (wire, callback) => {
        responses.push(parseResponse(wire))
        queueMicrotask(() => { callback(null); parentSide.emit('message', wire) })
        return true
      }
      parentSide.kill = signal => { queueMicrotask(() => exit(null, signal)); return true }
      parentSide.disconnect = () => {
        parentSide.connected = childSide.connected = false
        parentSide.emit('disconnect')
        childSide.emit('disconnect')
      }
      createWorker({ channel: childSide, pid,
        setTimer: clock.set, clearTimer: clock.clear,
        onStop({ normal }) {
          // Preserve ordered IPC message-before-disconnect/exit delivery here.
          queueMicrotask(() => exit(normal ? 0 : 1, null))
        },
        async createEndpoint({ endpoint, address }) {
          assert.equal(endpoint, label)
          assert.equal(address, `two-process-${'f'.repeat(32)}-${label}`)
          const committed = new Map()
          const observed = { label, closed: 0, calls: [] }
          endpoints.push(observed)
          return {
            publicBundle: bundle(label === 'client-a' ? 1 : 2),
            async bindPeer({ address: peer, expectedIdentityKey }) {
              assert.notEqual(peer, address)
              assert.deepEqual(expectedIdentityKey, bundle(label === 'client-a' ? 2 : 1).identityKey)
              observed.calls.push('pin')
            },
            async prepareText(text) {
              observed.calls.push('prepare')
              const id = (++serial).toString(16).padStart(64, '0')
              const bytes = Buffer.from(`opaque-double-${serial}`)
              const type = label === 'client-a' ? 3 : 2
              opaquePackets.set(bytes.toString('base64'), text)
              committed.set(id, { type, bytes })
              return { id, type, length: bytes.length }
            },
            async readPrepared(id) {
              observed.calls.push('read')
              assert.ok(committed.has(id))
              return committed.get(id)
            },
            async receive({ bytes }) {
              observed.calls.push('receive')
              assert.ok(opaquePackets.has(bytes.toString('base64')))
              return opaquePackets.get(bytes.toString('base64'))
            },
            close() { observed.closed += 1; committed.clear() },
          }
        },
      })
      return parentSide
    },
  })

  assert.deepEqual(await coordinator.start(), { ok: true })
  for (const from of ['client-a', 'client-b']) {
    assert.equal((await coordinator.exchange(from, `\uFEFFdouble ${from} 🌎`)).verified, true)
    const prepared = responses.filter(message => message.op === 'prepare').at(-1)
    const received = requests.filter(message => message.op === 'receive').at(-1)
    assert.equal(received.payload.ciphertext, prepared.payload.ciphertext)
    assert.equal(received.payload.type, prepared.payload.type)
  }
  const cleanup = await coordinator.close()
  assert.equal(cleanup.ok, true)
  assert.ok(cleanup.children.every(child => child.exitObserved && child.shutdownAcknowledged))
  assert.equal(endpoints.length, 2)
  assert.ok(endpoints.every(endpoint => endpoint.closed === 1))
  assert.deepEqual(endpoints[0].calls, ['pin', 'prepare', 'read', 'receive'])
  assert.deepEqual(endpoints[1].calls, ['pin', 'receive', 'prepare', 'read'])
  assert.equal(clock.jobs.size, 0)
})
