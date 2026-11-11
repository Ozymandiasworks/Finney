const DOCUMENT_URL = 'finney-local-prep://app/index.html'
const CHANNEL = 'finney:local-preparation:prepare'
const BASE = 'C:\\FinneyA1Lab\\local-message-preparation'
const MAX_CALLS = 20
const MAX_BYTES = 1024 * 1024
const CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
const ASSETS = Object.freeze({
  [DOCUMENT_URL]: ['index.html', 'text/html; charset=utf-8', 'mainFrame'],
  'finney-local-prep://app/style.css': ['style.css', 'text/css; charset=utf-8', 'stylesheet'],
  'finney-local-prep://app/renderer.js': ['renderer.js', 'text/javascript; charset=utf-8', 'script'],
})

const REPORTED_BOOLEANS = Object.freeze(['sandbox', 'contextIsolation', 'nodeIntegration',
  'nodeIntegrationInWorker', 'nodeIntegrationInSubFrames', 'devTools', 'webviewTag', 'webSecurity'])

function captureConfiguredPreferences(preferences) {
  const configured = { preloadPath: typeof preferences.preload === 'string' ? preferences.preload : null }
  for (const key of REPORTED_BOOLEANS) {
    configured[key] = typeof preferences[key] === 'boolean' ? preferences[key] : null
  }
  return Object.freeze(configured)
}

function reportedPreference(preferences, key, expectedType) {
  const present = preferences !== null && typeof preferences === 'object' && Object.hasOwn(preferences, key)
  const value = present ? preferences[key] : undefined
  const type = typeof value
  const result = { present, type, state: !present ? 'not-reported' :
    type === expectedType ? 'reported' : 'unknown', value: type === expectedType ? value : null }
  if (present && type !== expectedType) result.reason = 'wrong-type'
  if (expectedType === 'string') {
    result.originalLength = type === 'string' ? value.length : null
    result.truncated = type === 'string' && value.length > 1024
    if (type === 'string') result.value = value.slice(0, 1024)
  }
  return result
}

function comparablePreload(value) {
  return typeof value === 'string' && value.isWellFormed() && /^[a-zA-Z]:[\\/]/.test(value) &&
    !/[<>"|?*\u0000-\u001f]/.test(value) && !value.slice(2).includes(':')
}

function compareReportedPreload(reported, configuredPath) {
  if (!reported.present) return { state: 'unknown', reason: 'not-reported' }
  if (reported.type !== 'string') return { state: 'unknown', reason: 'wrong-type' }
  if (reported.truncated) return { state: 'unknown', reason: 'truncated' }
  if (!comparablePreload(reported.value)) return { state: 'unknown', reason: 'not-absolute-path-string' }
  if (!comparablePreload(configuredPath)) return { state: 'unknown', reason: 'configured-path-unknown' }
  return { state: reported.value === configuredPath ? 'match' : 'mismatch', reason: 'exact-path-string' }
}

function createReadinessEvidence(configured, preferences) {
  const reported = {}
  for (const key of REPORTED_BOOLEANS) reported[key] = reportedPreference(preferences, key, 'boolean')
  reported.preload = reportedPreference(preferences, 'preload', 'string')
  reported.preloadURL = reportedPreference(preferences, 'preloadURL', 'string')
  return { version: 2, configured, reported, preloadComparison: {
    preload: compareReportedPreload(reported.preload, configured.preloadPath),
    preloadURL: compareReportedPreload(reported.preloadURL, configured.preloadPath),
  } }
}

function validText(text) {
  return typeof text === 'string' && text.length > 0 && text.length <= 1024 &&
    text.isWellFormed() && Buffer.byteLength(text, 'utf8') <= 1024
}

function validRequest(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return false
  const keys = Reflect.ownKeys(value)
  if (keys.length !== 2 || !keys.includes('version') || !keys.includes('text')) return false
  const version = Object.getOwnPropertyDescriptor(value, 'version')
  const text = Object.getOwnPropertyDescriptor(value, 'text')
  return 'value' in version && 'value' in text && version.value === 1 && validText(text.value)
}

function admittedSender(event, window) {
  try {
    if (!window || window.isDestroyed() || window.webContents.isDestroyed()) return false
    const contents = window.webContents
    const frame = event.senderFrame
    return event.sender === contents && frame != null && frame === contents.mainFrame &&
      frame.parent === null && frame.url === DOCUMENT_URL && contents.getURL() === DOCUMENT_URL
  } catch { return false }
}

function requestAllowed(url, method, type) {
  return method === 'GET' && Object.hasOwn(ASSETS, url) && ASSETS[url][2] === type
}

function createPreparation({ getWindow, adapter }) {
  let calls = 0
  let pending = false
  let closing = false
  let closePromise
  const failure = code => ({ ok: false, code })
  function close() {
    closing = true
    if (closePromise) return closePromise
    const ownedAdapter = adapter
    adapter = null
    try { closePromise = Promise.resolve(ownedAdapter ? ownedAdapter.close() : null) }
    catch (error) { closePromise = Promise.reject(error) }
    // Failure paths may initiate close before main awaits it. Keep rejection
    // handled without converting an unknown child lifecycle into success.
    closePromise.catch(() => {})
    return closePromise
  }
  return Object.freeze({
    close,
    async prepare(event, request) {
      if (closing) return failure('CLOSED')
      if (!admittedSender(event, getWindow())) return failure('DENIED')
      if (calls >= MAX_CALLS) return failure('LIMIT')
      calls++
      if (pending) return failure('BUSY')
      if (!validRequest(request)) return failure('INVALID_REQUEST')
      pending = true
      try {
        const result = await adapter.prepare(request.text)
        if (closing) return failure('CLOSED')
        if (result?.ok === false && ['BUSY', 'LIMIT', 'INVALID_REQUEST'].includes(result.code)) {
          return failure(result.code)
        }
        if (result?.ok !== true || result.verified !== true ||
            typeof result.artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(result.artifactId) ||
            !Number.isInteger(result.ciphertextBytes) || result.ciphertextBytes < 1 ||
            result.ciphertextBytes > MAX_BYTES) {
          close()
          return failure('CLOSED')
        }
        return { ok: true, artifactId: result.artifactId, ciphertextBytes: result.ciphertextBytes, verified: true }
      } catch { close(); return failure('CLOSED') }
      finally { pending = false }
    },
  })
}

module.exports = { DOCUMENT_URL, CHANNEL, BASE, MAX_CALLS, MAX_BYTES, CSP,
  ASSETS, validText, validRequest, admittedSender, requestAllowed, createPreparation,
  captureConfiguredPreferences, createReadinessEvidence }
