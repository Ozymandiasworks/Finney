const test = require('node:test')
const assert = require('node:assert/strict')
const { captureConfiguredPreferences, createReadinessEvidence } = require('../app/policy')

const preload = 'C:\\FinneyA1Lab\\package\\app.asar\\preload.js'
const options = () => ({ preload, sandbox: true, contextIsolation: true, nodeIntegration: false,
  nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, devTools: false,
  webviewTag: false, webSecurity: true })

test('missing native fields remain unknown without configured fallback', () => {
  const supplied = { ...options(), session: { marker: 'not-reportable' } }
  const configured = captureConfiguredPreferences(supplied)
  supplied.preload = 'C:\\changed\\preload.js'
  supplied.devTools = true
  assert.equal(configured.preloadPath, preload)
  assert.equal(configured.devTools, false)
  assert.equal(Object.isFrozen(configured), true)
  assert.equal(Object.hasOwn(configured, 'session'), false)
  const native = Object.create({ preload, devTools: false })
  const evidence = createReadinessEvidence(configured, native)
  assert.equal(evidence.configured.devTools, false)
  for (const key of ['preload', 'preloadURL', 'devTools', 'sandbox']) {
    assert.equal(evidence.reported[key].present, false)
    assert.equal(evidence.reported[key].type, 'undefined')
    assert.equal(evidence.reported[key].state, 'not-reported')
    assert.equal(evidence.reported[key].value, null)
  }
  assert.deepEqual(evidence.preloadComparison.preload, { state: 'unknown', reason: 'not-reported' })
  assert.deepEqual(evidence.preloadComparison.preloadURL, { state: 'unknown', reason: 'not-reported' })
  assert.equal(createReadinessEvidence(configured, null).reported.devTools.state, 'not-reported')
})

test('typed native values stay separate from the captured constructor settings', () => {
  const configured = captureConfiguredPreferences(options())
  const evidence = createReadinessEvidence(configured, { ...options(), devTools: true })
  assert.equal(evidence.version, 2)
  assert.equal(evidence.configured.devTools, false)
  assert.deepEqual(evidence.reported.devTools,
    { present: true, type: 'boolean', state: 'reported', value: true })
  assert.equal(evidence.reported.sandbox.value, true)
  assert.equal(evidence.reported.nodeIntegration.value, false)
  assert.equal(evidence.reported.preload.present, true)
  assert.equal(evidence.reported.preload.type, 'string')
  assert.equal(evidence.reported.preload.value, preload)
  assert.equal(evidence.reported.preload.truncated, false)
  assert.deepEqual(evidence.preloadComparison.preload, { state: 'match', reason: 'exact-path-string' })
  assert.equal(Object.hasOwn(evidence, 'preloadFixed'), false)
})

test('mismatch, wrong types and truncated strings never become reported matches', () => {
  const configured = captureConfiguredPreferences(options())
  const longPath = preload + 'x'.repeat(1100)
  const evidence = createReadinessEvidence(configured, { preload: 'C:\\other\\preload.js',
    preloadURL: longPath, sandbox: 'true', devTools: 0 })
  assert.deepEqual(evidence.preloadComparison.preload, { state: 'mismatch', reason: 'exact-path-string' })
  assert.deepEqual(evidence.reported.sandbox,
    { present: true, type: 'string', state: 'unknown', value: null, reason: 'wrong-type' })
  assert.equal(evidence.reported.devTools.state, 'unknown')
  assert.equal(evidence.reported.devTools.value, null)
  assert.equal(evidence.reported.preloadURL.value.length, 1024)
  assert.equal(evidence.reported.preloadURL.originalLength, longPath.length)
  assert.equal(evidence.reported.preloadURL.truncated, true)
  assert.deepEqual(evidence.preloadComparison.preloadURL, { state: 'unknown', reason: 'truncated' })
  const fileURL = 'file:///C:/FinneyA1Lab/package/preload.js'
  const invalid = createReadinessEvidence(configured, { preload: 42, preloadURL: fileURL })
  assert.equal(invalid.reported.preload.type, 'number')
  assert.deepEqual(invalid.preloadComparison.preload, { state: 'unknown', reason: 'wrong-type' })
  assert.equal(invalid.reported.preloadURL.value, fileURL)
  assert.deepEqual(invalid.preloadComparison.preloadURL,
    { state: 'unknown', reason: 'not-absolute-path-string' })
})
