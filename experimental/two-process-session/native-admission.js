'use strict'

// Source proposal only. No native package or endpoint is loaded by this module.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')

function refuse() { throw new Error('TWO_PROCESS_ADMISSION_FAILED') }

// This pure predicate is also used by the real entrypoint. No flags or environment
// exceptions are introduced for fork. Node's IPC bootstrap must have consumed its
// internal NODE_* variables before this check, or admission fails closed.
function checkInvocation(snapshot, role) {
  if (!['coordinator', 'child'].includes(role) || !snapshot ||
      snapshot.version !== 'v24.19.0' || !snapshot.versions ||
      snapshot.versions.electron || !Array.isArray(snapshot.argv) ||
      snapshot.argv.length !== 2 || !Array.isArray(snapshot.execArgv) ||
      snapshot.execArgv.length !== 0 || !snapshot.env ||
      Object.keys(snapshot.env).some(name => /^(FINNEY_|ELECTRON_|NODE_)/i.test(name)) ||
      typeof snapshot.execPath !== 'string' ||
      snapshot.execPath.toLowerCase() !== 'c:\\program files\\nodejs\\node.exe') refuse()

  if (role === 'coordinator') {
    if (typeof snapshot.send !== 'undefined' || typeof snapshot.disconnect !== 'undefined' ||
        typeof snapshot.channel !== 'undefined' || typeof snapshot.connected !== 'undefined') refuse()
  } else if (typeof snapshot.send !== 'function' || typeof snapshot.disconnect !== 'function' ||
      !snapshot.channel || typeof snapshot.channel !== 'object' || snapshot.connected !== true) {
    refuse()
  }
}

function hashFile(filename) {
  const info = fs.lstatSync(filename)
  if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 ||
      fs.realpathSync.native(filename).toLowerCase() !== path.resolve(filename).toLowerCase()) {
    refuse()
  }
  return createHash('sha256').update(fs.readFileSync(filename)).digest('hex')
}

function admitNative(role) {
  checkInvocation(process, role)
  if (hashFile(process.execPath) !==
      '3602f2bb1a10f2cbab4c36886218a33c1ab3db87290e73b033c46c77147d0237') refuse()

  // Intentionally unchanged admission. Missing A1 policy/profile/evidence is an
  // error; this proposal supplies no fallback and creates no approval records.
  require('../a1/guest').requireGuest('offline')
  const sourceRoot = fs.realpathSync.native(path.resolve(__dirname, '../..'))
  if (sourceRoot.toLowerCase() !== 'c:\\finneya1lab\\source') refuse()

  const expectedEntry = path.join(__dirname, role === 'coordinator'
    ? 'integration/windows-native.cjs' : 'child-entry.cjs')
  if (typeof process.argv[1] !== 'string' ||
      path.resolve(process.argv[1]).toLowerCase() !== path.resolve(expectedEntry).toLowerCase()) refuse()
  // For a new proposed entrypoint there is no previously observed content hash.
  // This call enforces regular single-link file and canonical path checks only.
  hashFile(expectedEntry)

  const signalRoot = path.join(sourceRoot, 'node_modules/@signalapp/libsignal-client')
  const signalEntry = require.resolve('@signalapp/libsignal-client')
  if (signalEntry.toLowerCase() !== path.join(signalRoot, 'dist/index.js').toLowerCase()) refuse()
  const pinned = {
    'package.json': 'b5783355faf7bdd221067b6b9cc305a96e72a14501c123c8910d7e675da186a1',
    'dist/index.js': 'b37a4474bb084db142241fae74c2dfb74bd89441946f75ebc90f1b44b2cd1ce1',
    'dist/index.d.ts': '049566a537ee60337af8ab40a5098d29dd2b1654711301cda564a70c01230688',
    'prebuilds/win32-x64/@signalapp+libsignal-client.node': '6532d45c189d37da4ef74a5b87c094951b7044d0f4061132d9ce5cd484d65cef',
  }
  for (const [relative, expected] of Object.entries(pinned)) {
    if (hashFile(path.join(signalRoot, relative)) !== expected) refuse()
  }
  if (JSON.parse(fs.readFileSync(path.join(signalRoot, 'package.json'), 'utf8')).version !== '0.102.1') refuse()
  const protobufRoot = path.join(sourceRoot, 'node_modules/google-protobuf')
  if (hashFile(path.join(protobufRoot, 'package.json')) !==
      'fd1817b0624ef2a24e7047ef52f80d2fff92e70ebec9c21b741f2db1427900ce' ||
      JSON.parse(fs.readFileSync(path.join(protobufRoot, 'package.json'), 'utf8')).version !== '3.19.1' ||
      require.resolve('google-protobuf').toLowerCase() !==
        path.join(protobufRoot, 'google-protobuf.js').toLowerCase()) refuse()
  // Retain exactly the two raw source hashes already admitted by the fixture.
  const relayHashes = new Set([
    'c1a5d30cd8a760f03415f27f31336b09fa1faa1f5dbd3997fb2edde26b8ed800',
    '1b6ec5f60dd3fd7673bf2aaa207343a11c8ca6ed50a8627df02cd1e14ebe39ec',
  ])
  if (!relayHashes.has(hashFile(path.join(sourceRoot, 'src/cashweb/relay/relay_pb.js')))) refuse()
  return Object.freeze({ sourceRoot, signalEntry })
}

module.exports = { admitNative, checkInvocation }
