const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const test = require('node:test')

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
