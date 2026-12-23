const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')
const { createPeerBootstrap } = require('../app/peer-bootstrap')
const { createPreparation, DOCUMENT_URL, CHANNEL } = require('../app/policy')
const { createCoordinator } = require('../../two-process-session/coordinator')
const { Clock, ChildDouble, RUN } = require('../../two-process-session/test/coordinator-helpers')

const source = fs.readFileSync(path.join(__dirname, '../app/renderer.js'), 'utf8')

function renderer(prepare) {
  class Element {
    constructor() {
      this.children = []
      this.value = ''
      this.disabled = false
      this.content = ''
    }
    get textContent() { return this.content + this.children.map(child => child.textContent).join('') }
    set textContent(value) { this.content = value; this.children = [] }
    set innerHTML(value) { throw new Error('HTML interpolation is not permitted') }
    addEventListener(name, listener) { assert.equal(name, 'click'); this.click = listener }
    appendChild(child) { this.children.push(child) }
  }
  const elements = Object.fromEntries(['message', 'prepare', 'status', 'attempts', 'history']
    .map(id => [id, new Element()]))
  elements.attempts.textContent = "This window's submission attempts: 0/20."
  const document = {
    getElementById(id) { assert.ok(elements[id]); return elements[id] },
    createElement(tag) { assert.equal(tag, 'li'); return new Element() },
  }
  new vm.Script(source).runInNewContext({ document, window: { localPreparation: { prepare } } })
  return elements
}

test('earlier prepared references survive failure and another success without retaining input', async () => {
  const a = 'a'.repeat(64), b = 'b'.repeat(64)
  const inputs = ['<img src=x onerror=alert(1)>', 'synthetic failure', 'synthetic second success']
  const received = []
  let release
  const first = new Promise(resolve => { release = resolve })
  const responses = [first, { ok: false, code: 'INVALID_REQUEST' },
    { ok: true, artifactId: b, ciphertextBytes: 51, verified: true }]
  const ui = renderer(value => { received.push(value); return responses.shift() })
  assert.equal(ui.history.children.length, 0)
  ui.message.value = inputs[0]
  const pending = ui.prepare.click()
  assert.equal(ui.prepare.disabled, true)
  assert.equal(ui.message.disabled, true)
  await ui.prepare.click()
  assert.equal(received.length, 1)
  release({ ok: true, artifactId: a, ciphertextBytes: 50, verified: true })
  await pending
  assert.equal(ui.message.value, '')
  assert.equal(ui.prepare.disabled, false)
  const firstRow = ui.history.children[0]
  const firstMetadata = firstRow.textContent
  assert.equal(firstMetadata, '1 · Artifact ' + a + ' · 50 encrypted bytes · Verified locally at preparation.')
  for (let index = 1; index < inputs.length; index++) {
    ui.message.value = inputs[index]
    await ui.prepare.click()
    assert.equal(ui.message.value, '')
    assert.equal(ui.message.disabled, false)
    assert.equal(ui.prepare.disabled, false)
    assert.equal(ui.history.children[0], firstRow)
    assert.equal(firstRow.textContent, firstMetadata)
    if (index === 1) {
      assert.equal(ui.history.children.length, 1)
      assert.equal(ui.status.textContent, 'Preparation failed: INVALID_REQUEST')
    }
  }
  assert.deepEqual(received, inputs)
  assert.equal(ui.history.children.length, 2)
  assert.equal(ui.history.children[1].textContent,
    '2 · Artifact ' + b + ' · 51 encrypted bytes · Verified locally at preparation.')
  assert.equal(ui.attempts.textContent, "This window's submission attempts: 3/20.")
  for (const input of inputs) assert.equal(ui.history.textContent.includes(input), false)
  for (const code of ['LIMIT', 'CLOSED']) {
    let calls = 0
    const exhausted = renderer(() => { calls++; return { ok: false, code } })
    exhausted.message.value = 'synthetic limit'
    await exhausted.prepare.click()
    assert.equal(exhausted.message.value, '')
    assert.equal(exhausted.attempts.textContent, "This window's submission attempts: 1/20.")
    assert.equal(exhausted.prepare.disabled, true)
    assert.equal(exhausted.message.disabled, true)
    assert.equal(exhausted.history.children.length, 0)
    assert.equal(exhausted.status.textContent.includes('20 submission attempts'), false)
    await exhausted.prepare.click()
    assert.equal(calls, 1)
  }
})

test('pure h / empty / i composition preserves narrow preload, two ordered records and cleared input', async () => {
  // The real renderer, preload, main policy, bridge and coordinator are composed
  // here. Only Electron IPC/processes and cryptographic endpoint work are doubles.
  const clock = new Clock()
  const shared = { serial: 0, text: new Map() }
  const children = []
  const bootstrap = createPeerBootstrap({ runId: RUN,
    createCoordinator: options => createCoordinator({ ...options,
      setTimer: clock.set, clearTimer: clock.clear }),
    spawnChild(endpoint) {
      const child = new ChildDouble(endpoint, shared)
      children.push(child)
      return child
    },
  })
  const adapter = await bootstrap.start()
  const frame = { parent: null, url: DOCUMENT_URL }
  const contents = { mainFrame: frame, isDestroyed: () => false, getURL: () => DOCUMENT_URL }
  const window = { webContents: contents, isDestroyed: () => false }
  const event = { sender: contents, senderFrame: frame }
  const preparation = createPreparation({ getWindow: () => window, adapter })
  const invoked = []
  let bridge
  const electron = { contextBridge: { exposeInMainWorld(name, value) {
    assert.equal(name, 'localPreparation')
    bridge = value
  } }, ipcRenderer: { invoke(channel, request) {
    assert.equal(channel, CHANNEL)
    // Electron deserializes the request into the main realm; reproduce that
    // property here instead of admitting a foreign-realm object into the policy.
    const decoded = JSON.parse(JSON.stringify(request))
    invoked.push(decoded)
    return preparation.prepare(event, decoded)
  } } }
  new vm.Script(fs.readFileSync(path.join(__dirname, '../app/preload.js'), 'utf8'))
    .runInNewContext({ require(name) { assert.equal(name, 'electron'); return electron } })
  assert.deepEqual(Object.keys(bridge), ['prepare'])
  assert.equal(Object.isFrozen(bridge), true)
  const ui = renderer(text => bridge.prepare(text))
  let firstRow
  for (const [index, input] of ['h', '', 'i'].entries()) {
    ui.message.value = input
    await ui.prepare.click()
    assert.equal(ui.message.value, '')
    assert.equal(ui.prepare.disabled, false)
    assert.equal(ui.message.disabled, false)
    assert.equal(ui.history.children.length, index === 2 ? 2 : 1)
    if (index === 0) firstRow = ui.history.children[0]
    assert.equal(ui.history.children[0], firstRow)
    if (index === 1) {
      assert.equal(ui.status.textContent, 'Preparation failed: INVALID_REQUEST')
      assert.equal(invoked.length, 1, 'empty input must not cross renderer IPC')
      assert.equal(shared.serial, 1, 'empty input must not prepare ciphertext')
    }
  }
  assert.deepEqual(invoked, [{ version: 1, text: 'h' }, { version: 1, text: 'i' }])
  assert.equal(ui.attempts.textContent, "This window's submission attempts: 3/20.")
  assert.deepEqual(ui.history.children.map(row => row.textContent), [1, 2].map(index =>
    `${index} · Artifact ${String(index).padStart(64, '0')} · ` +
      `${Buffer.byteLength('double-ciphertext-' + index)} encrypted bytes · Verified locally at preparation.`))
  const [sender, recipient] = children
  assert.deepEqual(sender.requests.filter(request => request.op === 'prepare')
    .map(request => request.payload.text), ['h', 'i'])
  assert.equal(recipient.requests.filter(request => request.op === 'receive').length, 2)
  const report = await preparation.close()
  assert.equal(report.ok, true)
  assert.ok(report.children.every(child => child.shutdownAcknowledged && child.exitObserved &&
    child.exitCode === 0 && !child.terminationRequested))
  assert.equal(await bootstrap.close(), report)
  assert.equal(clock.jobs.size, 0)
})
