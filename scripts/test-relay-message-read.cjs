const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const { createRequire } = require('node:module')

const groups = []
const cleanupErrors = []
const ids = ['R01', 'R02', 'R03', 'R04', 'R05', 'R06']
let fixtureRoot
let nativeLoad
let handlesClosed = 0
let storeCloseCalls = 0

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex')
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
  const { LevelMessageStore } = localRequire(modulePath)
  assert.equal(typeof LevelMessageStore, 'function')
  const level = localRequire('level/package.json').version
  const leveldown = localRequire('leveldown/package.json').version
  assert.equal(level, '7.0.1')
  assert.equal(leveldown, '6.1.0')
  fs.mkdirSync(fixtureRoot, { recursive: true })
  const store = new LevelMessageStore(fixtureRoot)
  let handles = []
  try {
    await store.Open()
    handles = [store.db, store.metadataDb]
    const ordinary = {
      index: 'PUBLIC-ORDINARY',
      outbound: false,
      senderAddress: 'PUBLIC-SENDER',
      copartyAddress: 'PUBLIC-RECIPIENT',
      message: {
        outbound: false, status: 'public-fixture', receivedTime: 1, serverTime: 1,
        items: [{ type: 'text', text: 'PUBLIC-DUMMY' }], outpoints: [], senderAddress: 'PUBLIC-SENDER',
      },
    }
    const annotated = {
      ...ordinary, index: 'PUBLIC-ANNOTATED',
      receivedStampPositions: [{ outpointId: 'PUBLIC-OUTPOINT', transactionOrdinal: 0, voutOrdinal: 0 }],
    }
    const objects = [
      [ordinary.index, ordinary],
      [annotated.index, annotated],
      ['object-legacy', { legacy: 'PUBLIC-LEGACY', nested: { retained: true } }],
      ['object-empty', {}],
    ]
    const invalid = [null, [], [1], true, 0, 'PUBLIC-STRING']
    const marker = 'PUBLIC-STORED-CONTENT'
    const syntax = marker
    const wrongIndices = [
      'different-' + marker, 'BINDING-1', null, 0, {},
    ].map((index, number) => [`binding-${number}`, JSON.stringify({ ...ordinary, index })])
    await store.db.batch([
      ...objects.map(([key, value]) => ({ type: 'put', key, value: JSON.stringify(value) })),
      ...invalid.map((value, index) => ({ type: 'put', key: 'invalid-' + index, value: JSON.stringify(value) })),
      { type: 'put', key: 'syntax', value: syntax },
      ...wrongIndices.map(([key, value]) => ({ type: 'put', key, value })),
    ])
    const invalidStored = error => {
      assert.equal(error.name, 'Error')
      assert.equal(error.message, 'Invalid stored message')
      assert.equal(error.cause, undefined)
      assert.equal(String(error.stack).includes(marker), false)
      return true
    }
    const cases = [
      ['R01', async () => {
        for (const [key, value] of objects) {
          const result = await store.getMessage(key)
          assert.deepEqual(result, value)
          assert.equal(JSON.stringify(result), JSON.stringify(value))
        }
        return { ordinaryAndLegacyObjects: objects.length, deepAndSerializedEquality: true }
      }],
      ['R02', async () => {
        assert.equal(await store.getMessage('PUBLIC-MISSING'), undefined)
        return { actualProviderMissingKeyReturnsUndefined: true }
      }],
      ['R03', async () => {
        for (let index = 0; index < invalid.length; index++) {
          await assert.rejects(store.getMessage('invalid-' + index), {
            name: 'Error', message: 'Invalid stored message',
          })
        }
        return { rejectedValues: invalid, count: 6 }
      }],
      ['R04', async () => {
        await assert.rejects(store.getMessage('syntax'), invalidStored)
        assert.equal(await store.db.get('syntax'), syntax)
        return { sanitizedMalformedJson: true, originalRawPreserved: true }
      }],
      ['R05', async () => {
        const db = store.db
        const original = db.get
        const descriptor = Object.getOwnPropertyDescriptor(db, 'get')
        const expected = Object.assign(new Error('Synthetic provider read failure'), {
          notFound: true, code: 'LEVEL_NOT_FOUND',
        })
        let calls = 0
        db.get = function (key) {
          assert.equal(this, db)
          assert.equal(key, 'provider-error')
          calls++
          return Promise.reject(expected)
        }
        try {
          await assert.rejects(store.getMessage('provider-error'), error => error === expected)
          assert.equal(calls, 1)
        } finally {
          if (descriptor) Object.defineProperty(db, 'get', descriptor)
          else delete db.get
        }
        assert.equal(db.get, original)
        assert.deepEqual(await store.getMessage(ordinary.index), ordinary)
        return { exactErrorIdentity: true, seamCalls: calls, providerRestoredAndRead: true }
      }],
      ['R06', async () => {
        for (const [key, bytes] of wrongIndices) {
          await assert.rejects(store.getMessage(key), invalidStored)
          assert.equal(await store.db.get(key), bytes)
        }
        return { conflictingOwnIndicesRefused: wrongIndices.length, originalRawPreserved: true }
      }],
    ]
    for (const [id, run] of cases) {
      try {
        groups.push({ id, status: 'PASS', detail: await run() })
      } catch (error) {
        groups.push({ id, status: 'FAIL', error: { name: error.name, message: error.message } })
        break
      }
    }
    const expectedNative = path.join(path.dirname(localRequire.resolve('leveldown/package.json')), 'prebuilds', 'win32-x64', 'node.napi.node')
    assert.deepEqual(Object.keys(require.cache).filter(value => value.endsWith('.node')), [expectedNative])
    const bytes = fs.readFileSync(expectedNative)
    nativeLoad = { path: expectedNative, bytes: bytes.length, sha256: sha256(bytes), level, leveldown }
  } finally {
    storeCloseCalls++
    try {
      await store.Close()
      assert.equal(handles.length, 2)
      for (const handle of handles) {
        assert.equal(handle.isClosed(), true)
        handlesClosed++
      }
    } catch (error) {
      cleanupErrors.push({ name: error.name, message: error.message })
      throw error
    }
  }
}

main().then(() => {
  const passed = groups.filter(group => group.status === 'PASS').length
  const failed = groups.filter(group => group.status === 'FAIL').length
  const unexecuted = ids.filter(id => !groups.some(group => group.id === id))
  const success = passed === ids.length && failed === 0 && unexecuted.length === 0 && cleanupErrors.length === 0 && handlesClosed === 2
  process.stdout.write(JSON.stringify({
    node: process.version, platform: process.platform, arch: process.arch,
    emittedModule: process.argv[2], fixtureRoot, groups, passed, failed, skipped: 0, unexecuted,
    storeSessions: 1, storeCloseCalls, handlesClosed, cleanupErrors, nativeLoad,
    fixtures: inventory(fixtureRoot), success,
    limits: 'Point-read container and own-index binding. Real provider reads and one restored per-instance rejection seam. No deep schema, authentication, custody, durability or full-app qualification.',
  }, null, 2) + '\n')
  process.exitCode = success ? 0 : 1
}).catch(error => {
  process.stdout.write(JSON.stringify({
    success: false, error: { name: error.name, message: error.message },
    groups, storeCloseCalls, handlesClosed, cleanupErrors, nativeLoad, fixtureRoot,
    fixtures: inventory(fixtureRoot),
  }, null, 2) + '\n')
  process.exitCode = 1
})
