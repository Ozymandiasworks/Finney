'use strict'

// PURE TEST: snapshots only. Never calls admitNative, forks a process, reads
// approval records, imports libsignal, or runs the existing native regression.
const assert = require('node:assert/strict')
const test = require('node:test')
const { checkInvocation } = require('../native-admission')

function snapshot(role = 'coordinator') {
  const value = {
    version: 'v24.19.0',
    versions: { node: '24.19.0' },
    argv: ['C:\\Program Files\\nodejs\\node.exe', 'fixture-entry.cjs'],
    execArgv: [],
    env: { SystemRoot: 'C:\\Windows', PATH: 'fixture-path' },
    execPath: 'C:\\Program Files\\nodejs\\node.exe',
  }
  if (role === 'child') Object.assign(value, {
    connected: true,
    channel: {},
    send() {},
    disconnect() {},
  })
  return value
}

function refused(value, role) {
  assert.throws(() => checkInvocation(value, role),
    { message: 'TWO_PROCESS_ADMISSION_FAILED' })
}

test('pure invocation snapshots admit only their intended IPC role', () => {
  assert.doesNotThrow(() => checkInvocation(snapshot(), 'coordinator'))
  assert.doesNotThrow(() => checkInvocation(snapshot('child'), 'child'))
  refused(snapshot(), 'child')
  refused(snapshot('child'), 'coordinator')
  for (const role of [undefined, '', 'browser', 'renderer', {}, 1]) {
    refused(snapshot(), role)
  }
  for (const value of [undefined, null, false, {}]) refused(value, 'coordinator')
})

test('both roles retain the exact pinned runtime and executable constraint', () => {
  for (const role of ['coordinator', 'child']) {
    for (const version of ['v24.22.1', 'v24.18.0', '24.19.0', 'v22.19.0', undefined]) {
      refused({ ...snapshot(role), version }, role)
    }
    for (const execPath of ['', undefined, '/usr/bin/node',
      'C:\\other\\node.exe', 'C:\\Program Files\\nodejs\\..\\nodejs\\node.exe']) {
      refused({ ...snapshot(role), execPath }, role)
    }
    assert.doesNotThrow(() => checkInvocation({ ...snapshot(role),
      execPath: 'c:\\PROGRAM FILES\\NODEJS\\NODE.EXE' }, role))
    refused({ ...snapshot(role), versions: undefined }, role)
    refused({ ...snapshot(role), versions: { node: '24.19.0', electron: '44.3.0' } }, role)
  }
})

test('both roles retain exactly two argv entries and no execArgv', () => {
  for (const role of ['coordinator', 'child']) {
    for (const argv of [undefined, {}, [], ['node'],
      [...snapshot(role).argv, 'client-a']]) refused({ ...snapshot(role), argv }, role)
    for (const execArgv of [undefined, {}, '--inspect', ['--inspect'],
      ['--require', 'injection.js'], ['--test'], ['--experimental-permission']]) {
      refused({ ...snapshot(role), execArgv }, role)
    }
  }
})

test('all forbidden environment prefixes remain forbidden including IPC bootstrap names', () => {
  const forbidden = ['FINNEY_', 'FINNEY_TEST', 'finney_test',
    'ELECTRON_', 'ELECTRON_RUN_AS_NODE', 'electron_run_as_node',
    'NODE_', 'NODE_OPTIONS', 'NODE_PATH', 'node_options',
    'NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'node_channel_fd']
  for (const role of ['coordinator', 'child']) {
    for (const key of forbidden) {
      for (const value of ['', '3', undefined]) {
        const input = snapshot(role)
        input.env[key] = value
        refused(input, role)
        assert.ok(Object.hasOwn(input.env, key), 'guard never scrubs forbidden names')
      }
    }
    refused({ ...snapshot(role), env: undefined }, role)
    const allowed = snapshot(role)
    allowed.env.PATH = 'unchanged'
    allowed.env.SystemRoot = 'C:\\Windows'
    assert.doesNotThrow(() => checkInvocation(allowed, role))
    assert.equal(allowed.env.PATH, 'unchanged')
  }
})

test('coordinator rejects each defined inherited IPC property independently', () => {
  for (const [key, values] of Object.entries({
    send: [() => {}, null, false],
    disconnect: [() => {}, null, false],
    channel: [{}, null, false],
    connected: [true, false, null],
  })) {
    for (const value of values) refused({ ...snapshot(), [key]: value }, 'coordinator')
  }
})

test('child requires a connected channel and both IPC functions', () => {
  for (const [key, values] of Object.entries({
    send: [undefined, null, true, {}],
    disconnect: [undefined, null, true, {}],
    channel: [undefined, null, false, '3', 3],
    connected: [undefined, null, false, 'true', 1],
  })) {
    for (const value of values) refused({ ...snapshot('child'), [key]: value }, 'child')
  }
})
