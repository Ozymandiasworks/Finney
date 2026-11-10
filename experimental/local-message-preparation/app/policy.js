const DOCUMENT_URL = 'finney-local-prep://app/index.html'
const CHANNEL = 'finney:local-preparation:prepare'
const LABEL = 'finney-local-message-preparation-v1'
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

function createPreparation({ getWindow, receiver, store }) {
  let calls = 0
  let pending = false
  let closing = false
  const failure = code => ({ ok: false, code })
  return Object.freeze({
    close() { closing = true; receiver = null; store = null },
    async prepare(event, request) {
      if (closing) return failure('CLOSED')
      if (!admittedSender(event, getWindow())) return failure('DENIED')
      if (calls >= MAX_CALLS) return failure('LIMIT')
      calls++
      if (pending) return failure('BUSY')
      if (!validRequest(request)) return failure('INVALID_REQUEST')
      pending = true
      let plaintext, sealed, ciphertext, reopened, opened
      try {
        plaintext = Buffer.from(request.text, 'utf8')
        sealed = await receiver.getPublicKey().seal(plaintext, LABEL)
        if (closing) return failure('CLOSED')
        if (!(sealed instanceof Uint8Array) || sealed.length < 1 || sealed.length > MAX_BYTES) {
          return failure('PREPARATION_FAILED')
        }
        ciphertext = Buffer.from(sealed)
        const artifactId = await store.put(ciphertext)
        if (closing) return failure('CLOSED')
        if (typeof artifactId !== 'string' || !/^[0-9a-f]{64}$/.test(artifactId)) {
          return failure('PREPARATION_FAILED')
        }
        reopened = await store.get(artifactId)
        if (closing) return failure('CLOSED')
        if (!Buffer.isBuffer(reopened) || !reopened.equals(ciphertext)) {
          return failure('PREPARATION_FAILED')
        }
        opened = await receiver.open(reopened, LABEL)
        if (closing) return failure('CLOSED')
        if (!(opened instanceof Uint8Array) || opened.length !== plaintext.length ||
            !plaintext.equals(opened)) return failure('PREPARATION_FAILED')
        return { ok: true, artifactId, ciphertextBytes: ciphertext.length, verified: true }
      } catch { return failure('PREPARATION_FAILED') }
      finally {
        for (const bytes of [plaintext, opened]) {
          if (bytes instanceof Uint8Array) bytes.fill(0)
        }
        pending = false
      }
    },
  })
}

module.exports = { DOCUMENT_URL, CHANNEL, LABEL, BASE, MAX_CALLS, MAX_BYTES, CSP,
  ASSETS, validText, validRequest, admittedSender, requestAllowed, createPreparation,
  captureConfiguredPreferences, createReadinessEvidence }
