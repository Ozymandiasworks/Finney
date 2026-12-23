const assert = require('node:assert/strict')
const path = require('node:path')
const test = require('node:test')
const { resolveBuildTarget } = require('../build-target')

const root = path.resolve('build-target-fixture')
const networks = ['xec-testnet', 'xec-regtest']
const id = '0123456789abcdef0123456789abcdef'
const resolve = args => resolveBuildTarget(args, root, networks)

test('legacy regtest retains its original destination', () => {
  assert.deepEqual(resolve(['xec-regtest']), {
    network: 'xec-regtest', destination: path.join(root, 'dist', 'a1', 'xec-regtest'),
  })
})

test('legacy testnet retains its original destination', () => {
  assert.equal(resolve(['xec-testnet']).destination, path.join(root, 'dist', 'a1', 'xec-testnet'))
})

test('explicit build ID selects a bounded fresh destination', () => {
  assert.deepEqual(resolve(['xec-regtest', '--build-id', id]), {
    network: 'xec-regtest', destination: path.join(root, 'dist', 'a1', 'builds', id, 'xec-regtest'),
  })
})

test('different IDs and the legacy invocation remain distinct', () => {
  const destinations = [resolve(['xec-regtest']).destination,
    resolve(['xec-regtest', '--build-id', id]).destination,
    resolve(['xec-regtest', '--build-id', 'f'.repeat(32)]).destination]
  assert.equal(new Set(destinations).size, 3)
})

test('missing network or incomplete option is rejected', () => {
  for (const args of [[], ['xec-regtest', '--build-id'], ['--build-id', id]]) {
    assert.equal(resolve(args), null)
  }
})

test('wrong ID length or alphabet is rejected', () => {
  for (const value of ['', 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32), 'g'.repeat(32)]) {
    assert.equal(resolve(['xec-regtest', '--build-id', value]), null)
  }
})

test('a trailing newline cannot bypass the ID grammar', () => {
  assert.equal(resolve(['xec-regtest', '--build-id', id + '\n']), null)
})

test('ID path separators and traversal are rejected', () => {
  for (const value of ['../' + 'a'.repeat(29), '..\\' + 'a'.repeat(29), '/' + 'a'.repeat(31)]) {
    assert.equal(resolve(['xec-regtest', '--build-id', value]), null)
  }
})

test('duplicate build ID options are rejected', () => {
  assert.equal(resolve(['xec-regtest', '--build-id', id, '--build-id', id]), null)
})

test('extra arguments and equals syntax are rejected', () => {
  for (const args of [['xec-regtest', '--build-id', id, 'extra'], ['xec-regtest', '--build-id=' + id]]) {
    assert.equal(resolve(args), null)
  }
})

test('unsupported and traversing network names are rejected', () => {
  for (const network of ['xec-mainnet', '../xec-regtest', 'xec-regtest/child']) {
    assert.equal(resolve([network]), null)
    assert.equal(resolve([network, '--build-id', id]), null)
  }
})

test('option names are exact and fresh testnet stays separate', () => {
  assert.equal(resolve(['xec-regtest', '--BUILD-ID', id]), null)
  assert.equal(resolve(['xec-testnet', '--build-id', id]).destination,
    path.join(root, 'dist', 'a1', 'builds', id, 'xec-testnet'))
})
