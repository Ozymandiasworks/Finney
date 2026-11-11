'use strict'

const FAILURES = new Set(['INVALID_RESPONSE', 'IPC_FAILED', 'CHILD_EXIT', 'REQUEST_TIMEOUT',
  'INVALID_REQUEST', 'LIFETIME_TIMEOUT', 'START_FAILED', 'TEXT_MISMATCH', 'EXCHANGE_FAILED',
  'SHUTDOWN_FAILED', 'EXIT_TIMEOUT', 'START_CANCELLED'])
const CLEANUP_KEYS = ['ok', 'failure', 'children', 'unobservedDirectChildren', 'descendantControl']
const CHILD_KEYS = ['endpoint', 'pid', 'shutdownAcknowledged', 'exitObserved', 'exitCode',
  'signal', 'terminationRequested', 'terminationAccepted']

function record(value, keys) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype ||
      Reflect.ownKeys(value).length !== keys.length) return false
  return keys.every(key => Object.hasOwn(value, key) &&
    Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'))
}

function unknownCleanup() {
  // A rejected/malformed result supplies no trustworthy inventory. In particular,
  // null is not a claim that zero children remain or that termination succeeded.
  return Object.freeze({ ok: false, failure: 'CLEANUP_UNCONFIRMED', children: null,
    unobservedDirectChildren: null, descendantControl: 'not-established' })
}

function cleanupMetadata(value) {
  try {
    if (!record(value, CLEANUP_KEYS) || typeof value.ok !== 'boolean' ||
        !(value.failure === null || FAILURES.has(value.failure)) ||
        value.descendantControl !== 'not-established' || !Array.isArray(value.children) ||
        value.children.length > 2 || Reflect.ownKeys(value.children).length !== value.children.length + 1 ||
        Array.from({ length: value.children.length }, (_, index) =>
          Object.getOwnPropertyDescriptor(value.children, String(index)))
          .some(descriptor => !descriptor || !Object.hasOwn(descriptor, 'value'))) return unknownCleanup()
    const endpoints = new Set()
    const children = value.children.map(child => {
      if (!record(child, CHILD_KEYS) || !['client-a', 'client-b'].includes(child.endpoint) ||
          endpoints.has(child.endpoint) ||
          !(child.pid === null || (Number.isSafeInteger(child.pid) && child.pid > 0 && child.pid <= 0xffffffff)) ||
          typeof child.shutdownAcknowledged !== 'boolean' || typeof child.exitObserved !== 'boolean' ||
          !(child.exitCode === null || Number.isSafeInteger(child.exitCode)) ||
          !(child.signal === null || (typeof child.signal === 'string' && /^SIG[A-Z0-9]{1,24}$/.test(child.signal))) ||
          typeof child.terminationRequested !== 'boolean' ||
          !(child.terminationAccepted === null || typeof child.terminationAccepted === 'boolean') ||
          (!child.terminationRequested && child.terminationAccepted !== null) ||
          (!child.exitObserved && (child.exitCode !== null || child.signal !== null))) throw new Error()
      endpoints.add(child.endpoint)
      return Object.freeze(Object.fromEntries(CHILD_KEYS.map(key => [key, child[key]])))
    })
    const unobserved = children.filter(child => !child.exitObserved).length
    if (value.unobservedDirectChildren !== unobserved) return unknownCleanup()
    const normal = children.length !== 1 &&
      new Set(children.map(child => child.pid)).size === children.length && children.every(child =>
      child.pid !== null &&
      child.shutdownAcknowledged && child.exitObserved && child.exitCode === 0 &&
      child.signal === null && !child.terminationRequested && child.terminationAccepted === null)
    // Preserve the reported observations, but never promote ACK-only, forced or
    // unconfirmed cleanup to normal completion, even if a producer says ok:true.
    const ok = value.ok && value.failure === null && normal
    return Object.freeze({ ok, failure: ok ? null : value.failure || 'CLEANUP_UNCONFIRMED',
      children: Object.freeze(children), unobservedDirectChildren: unobserved,
      descendantControl: 'not-established' })
  } catch (_) { return unknownCleanup() }
}

function createShutdown({ closeAdmission, report, finish }) {
  if ([closeAdmission, report, finish].some(callback => typeof callback !== 'function')) {
    throw new Error('INVALID_SHUTDOWN')
  }
  let closing = false
  let exitAllowed = false
  let failed = false
  let completion = null

  function begin(failure = false) {
    failed = failed || failure === true
    if (completion) return completion
    closing = true
    let settle
    const pending = new Promise(resolve => { settle = resolve })
    // Install before closeAdmission so synchronous callbacks cannot start a
    // second cleanup. No timer or termination protocol is added here: Task1 owns
    // all lifecycle deadlines and directly owned child handles.
    completion = pending.then(async value => {
      const cleanup = cleanupMetadata(value)
      let result = Object.freeze({ event: 'local-preparation-closed', ok: !failed && cleanup.ok, cleanup })
      try { await report(result) } catch (_) { failed = true }
      const ok = !failed && cleanup.ok
      if (result.ok !== ok) result = Object.freeze({ ...result, ok })
      exitAllowed = true
      try { await finish({ ok }) } catch (_) {
        result = Object.freeze({ ...result, ok: false })
      }
      return result
    })
    // Admission is sealed in the same turn, before any asynchronous wait.
    try { Promise.resolve(closeAdmission()).then(settle, () => settle(null)) }
    catch (_) { settle(null) }
    return completion
  }

  return Object.freeze({ begin, isClosing: () => closing, mayExit: () => exitAllowed })
}

module.exports = { createShutdown }
