require('../../a1/guest').requireGuest('offline')

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const policy = require('../app/policy')
const source = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
const id = 'a'.repeat(64)

function fixture(fault) {
  const trace = []
  const frame = { parent: null, url: policy.DOCUMENT_URL }
  const contents = { mainFrame: frame, isDestroyed: () => false, getURL: () => policy.DOCUMENT_URL }
  const window = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: frame }
  let closes = 0
  const adapter = {
    prepare(text) {
      trace.push('prepare')
      assert.equal(typeof text, 'string')
      if (fault === 'throw') throw Error('synthetic adapter fault')
      if (fault === 'closed') return { ok: false, code: 'CLOSED' }
      return { ok: true, artifactId: id, ciphertextBytes: fault === 'malformed' ? 0 : 3, verified: true }
    },
    close() { closes += 1 },
  }
  return { trace, frame, contents, window, event, adapter,
    prepare: policy.createPreparation({ getWindow: () => window, adapter }),
    closes: () => closes }
}

function preload(invoke) {
  let exposed
  const electron = { contextBridge: { exposeInMainWorld(name, value) {
    assert.equal(name, 'localPreparation'); exposed = value
  } }, ipcRenderer: { invoke } }
  vm.runInNewContext(source('app/preload.js'), { require(name) {
    assert.equal(name, 'electron'); return electron
  } })
  assert.deepEqual(Object.keys(exposed), ['prepare'])
  assert.equal(Object.isFrozen(exposed), true)
  return exposed
}

test('1 contract only: fixed two-process wiring and package declaration; actual native/ABI evidence separate', () => {
  assert.equal(JSON.parse(source('app/package.json')).dependencies['@signalapp/libsignal-client'], '0.102.1')
  assert.match(source('app/main.js'), /require\('\.\.\/\.\.\/two-process-session\/coordinator'\)/)
  assert.match(source('app/main.js'), /createPeerBootstrap/)
  assert.match(source('app/peer-bootstrap.js'), /\.exchange\('client-a', text\)/)
  assert.doesNotMatch(source('app/main.js'), /PrivateKey\.generate\(|createEphemeralClient|createPeerPreparationAdapter|import\('@signalapp\/libsignal-client'\)/)
})

test('2 injected contract: trusted adapter returns metadata only', async () => {
  const f = fixture()
  const result = await f.prepare.prepare(f.event, { version: 1, text: 'synthetic text' })
  assert.deepEqual(f.trace, ['prepare'])
  assert.deepEqual(result, { ok: true, artifactId: id, ciphertextBytes: 3, verified: true })
})

test('3 injected failures: terminal adapter failure exposes no success or retry', async () => {
  for (const fault of ['throw', 'closed', 'malformed']) {
    const f = fixture(fault)
    assert.deepEqual(await f.prepare.prepare(f.event, { version: 1, text: 'synthetic' }),
      { ok: false, code: 'CLOSED' })
    assert.deepEqual(await f.prepare.prepare(f.event, { version: 1, text: 'again' }),
      { ok: false, code: 'CLOSED' })
    assert.deepEqual(f.trace, ['prepare'])
    assert.equal(f.closes(), 1)
  }
})

test('4 contract: exact requests, Unicode, independent quotas and no queued overlap', async () => {
  const texts = ['', 1, null, '\ud800', '\udc00', 'a'.repeat(1025), '\u20ac'.repeat(342)]
  const requests = [{}, { version: 2, text: 'x' }, { version: 1, text: 'x', extra: 1 },
    { version: 1 }, [], ...texts.map(text => ({ version: 1, text }))]
  const f = fixture()
  for (const request of requests) assert.equal((await f.prepare.prepare(f.event, request)).code, 'INVALID_REQUEST')
  assert.equal(f.trace.length, 0)
  for (const text of ['a'.repeat(1024), '\u{1f600}'.repeat(256), '\u20ac'.repeat(341)]) {
    assert.equal(policy.validText(text), true)
  }
  const q = fixture()
  for (let index = 0; index < 20; index++) assert.equal((await q.prepare.prepare(q.event, {})).code, 'INVALID_REQUEST')
  assert.equal((await q.prepare.prepare(q.event, { version: 1, text: 'x' })).code, 'LIMIT')
  const p = preload(() => { throw Error('invalid input must not invoke IPC') })
  for (let index = 0; index < 20; index++) assert.equal((await p.prepare(texts[index % texts.length])).code, 'INVALID_REQUEST')
  assert.equal((await p.prepare('x')).code, 'LIMIT')
  let release
  const busy = fixture()
  busy.adapter.prepare = () => new Promise(resolve => { release = resolve })
  const first = busy.prepare.prepare(busy.event, { version: 1, text: 'x' })
  assert.equal((await busy.prepare.prepare(busy.event, { version: 1, text: 'y' })).code, 'BUSY')
  busy.prepare.close()
  release({ ok: true, artifactId: id, ciphertextBytes: 3, verified: true })
  assert.equal((await first).code, 'CLOSED')
  assert.equal(busy.trace.length, 0)
  let finish, invocations = 0
  const bridge = preload(() => { invocations++; return new Promise(resolve => { finish = resolve }) })
  const pending = bridge.prepare('x')
  assert.equal((await bridge.prepare('y')).code, 'BUSY')
  finish({ ok: false, code: 'PREPARATION_FAILED' })
  await pending
  assert.equal(invocations, 1)
})

test('5 contract: foreign/stale/subframe/URL/closed-window senders cannot reach dependencies', async () => {
  for (const mutate of [
    f => { f.event.sender = {} }, f => { f.event.senderFrame = null },
    f => { f.event.senderFrame = { ...f.frame } }, f => { f.frame.parent = {} },
    f => { f.frame.url += '?q=1' }, f => { f.frame.url += '#fragment' },
    f => { f.contents.getURL = () => 'finney-local-prep://app/style.css' },
    f => { f.window.isDestroyed = () => true }, f => { f.contents.isDestroyed = () => true },
  ]) {
    const f = fixture()
    mutate(f)
    assert.equal((await f.prepare.prepare(f.event, { version: 1, text: 'x' })).code, 'DENIED')
    assert.equal(f.trace.length, 0)
  }
})

test('6 contract only: exact assets/CSP and reused window guards; packaged/OS checks unexecuted', () => {
  for (const [url, [, , type]] of Object.entries(policy.ASSETS)) {
    assert.equal(policy.requestAllowed(url, 'GET', type), true)
    for (const other of [url + '?x=1', url + '#x', 'https://example.invalid/']) {
      assert.equal(policy.requestAllowed(other, 'GET', type), false)
    }
    assert.equal(policy.requestAllowed(url, 'POST', type), false)
  }
  assert.match(policy.CSP, /connect-src 'none'/)
  assert.doesNotMatch(policy.CSP, /unsafe-inline|unsafe-eval/)
  const main = source('app/main.js')
  const start = main.indexOf("  app.on('certificate-error'")
  const end = main.indexOf("  app.on('open-url'")
  assert.ok(start >= 0 && end > start && end < main.indexOf('app.whenReady()'))
  const handlers = new Map()
  vm.runInNewContext(main.slice(start, end), { app: { on(name, handler) {
    assert.equal(handlers.has(name), false)
    handlers.set(name, handler)
  } } })
  assert.deepEqual([...handlers.keys()], ['certificate-error', 'select-client-certificate', 'login'])
  for (const contents of [{}, null]) {
    const calls = []
    handlers.get('select-client-certificate')({ preventDefault() {
      calls.push(['preventDefault'])
    } }, contents, 'https://example.invalid/', [{}], (...args) => {
      calls.push(['callback', ...args])
    })
    assert.deepEqual(calls, [['preventDefault'], ['callback']])
  }
  const { windowOptions } = require('../../a1/app/guards')
  const prefs = windowOptions({}).webPreferences
  assert.equal(prefs.sandbox, true)
  assert.equal(prefs.contextIsolation, true)
  for (const key of ['nodeIntegration', 'nodeIntegrationInWorker', 'nodeIntegrationInSubFrames',
    'webviewTag', 'devTools', 'navigateOnDragDrop', 'spellcheck']) assert.equal(prefs[key], false)
})

test('7 contract only: bounded inspector/storage wiring; actual ACL/provider/fault fixtures unexecuted', () => {
  const inspector = source('app/inspect-boundary.ps1')
  for (const refusal of ['RUN_ALREADY_EXISTS', 'FOREIGN_PATH_ACCESS', 'REPARSE_PATH_DENIED',
    'OUTBOUND_ALLOW_RULE_PRESENT', 'BOUNDARY_SCAN_LIMIT', 'NONEMPTY_NEW_RUN']) assert.ok(inspector.includes(refusal))
  assert.match(source('app/main.js'), /senderArtifacts/)
  assert.match(source('app/main.js'), /recipientArtifacts/)
  assert.match(source('app/peer-bootstrap.js'), /spawnChild/)
  assert.doesNotMatch(source('app/peer-bootstrap.js'), /createArtifactStore|createEphemeralClient|createPeerPreparationAdapter/)
  assert.ok(source('app/main.js').indexOf("inspect(runId, 'after')") <
    source('app/main.js').indexOf('closeNativeRoutes(electron)'))
  assert.ok(source('app/main.js').indexOf('closeNativeRoutes(electron)') <
    source('app/main.js').indexOf('await bootstrap.start()'))
})

test('8 contract only: close rejects further work and UI clears input; real lifecycle/preservation unexecuted', async () => {
  const f = fixture()
  f.prepare.close()
  assert.equal((await f.prepare.prepare(f.event, { version: 1, text: 'x' })).code, 'CLOSED')
  assert.equal(f.trace.length, 0)
  assert.match(source('app/renderer.js'), /text\.value = ''/)
  assert.match(source('app/renderer.js'), /textContent/)
  assert.doesNotMatch(source('app/renderer.js'), /innerHTML|localStorage|sessionStorage/)
  assert.match(source('app/index.html'), /temporary receiver key is lost on exit/)
})
