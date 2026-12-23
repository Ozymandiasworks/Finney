#!/usr/bin/env node

const crypto = require('crypto')
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')

function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function sha256(relative) {
  return crypto
    .createHash('sha256')
    .update(fs.readFileSync(path.join(root, relative)))
    .digest('hex')
}

// Keep the alpha.19 stamp-key and canonical transaction-ID baselines. The
// constructor intentionally differs since 7001aa7, which marks stamp payments
// for the testnet wallet's spendable-change policy. test-sender-history.js
// checks the actual reviewed amount, fee, change, and accepted transaction.
const coreHashes = {
  'src/cashweb/relay/crypto.ts':
    'cf6e163925a7e6d88792da945dd914555d16eda3bfc75c9138ed3fee02ac00ee',
  'src/cashweb/relay/constructors.ts':
    'a3c7f25ae9ff7547607bcaded0fe74abf7de80b2e70863cf91375befb95d8552',
  'local_modules/bitcore-lib-xec/lib/transaction/transaction.js':
    'b6174070999db7b69922655dad5b36ac70c3ff087a43e3a9d45d138ee1975f5b',
}

for (const [file, expected] of Object.entries(coreHashes)) {
  const actual = sha256(file)
  assert(actual === expected, `Core-lock hash changed for ${file}: ${actual}`)
  console.log(`PASS: core-lock hash ${file}`)
}

const constants = read('src/utils/constants.ts')
assert(
  /export const SATS_PER_XEC = 100\b/.test(constants),
  '1 XEC must remain exactly 100 satoshis',
)
assert(
  /export const XEC_DUST_SATS = 546\b/.test(constants),
  'XEC dust/message stamp baseline must remain 546 satoshis',
)
assert(
  /export const defaultAcceptancePrice = XEC_DUST_SATS\b/.test(constants),
  'Default recipient acceptance price no longer equals XEC dust',
)
assert(
  /export const defaultStampAmount = XEC_DUST_SATS\b/.test(constants),
  'Default outbound stamp amount no longer equals XEC dust',
)
console.log('PASS: XEC denomination and 5.46 XEC stamp constants locked')

const relay = read('src/cashweb/relay/index.ts')
// test-sender-history.js exercises payment ordering, the immutable relay retry,
// delivery-pending state, store ownership, and history after reopening.

assert(
  relay.includes('deriveReceivedStampKeys(') &&
    relay.includes('resolveLiveReceivedStamp(') &&
    relay.includes('Resolved legacy received stamp to canonical XEC outpoint'),
  'Received-stamp restart/canonical recovery path is missing',
)
console.log('PASS: recipient stamp restart/canonical recovery path present')

const chatMessage = read('src/components/chat/messages/ChatMessage.vue')
assert(
  chatMessage.includes('const showDevelopmentStampControls = false'),
  'Development stamp redemption control is not hidden from normal chat UI',
)
console.log('PASS: development redemption control hidden from normal UI')

const topic = read('src/pages/Topic.vue')
assert(
  topic.includes('const topicRefreshIntervalMs = 15_000'),
  'Topic polling is not using the stabilized 15-second interval',
)
assert(
  !topic.includes('setTimeout(timedRefresh, 1000)'),
  'Inherited one-second topic polling is still active',
)
console.log('PASS: inherited one-second topic polling removed')

const secondLauncher = read('scripts/run-second-test-client.ps1')
assert(
  !secondLauncher.includes('Do not fund either test identity yet'),
  'Obsolete launcher funding warning is still present',
)
const launcher = read('scripts/run-windows.ps1')
assert(
  launcher.includes('$logName') &&
    launcher.includes('All output is also being saved to '),
  'Launcher no longer reports the per-instance log filename',
)
console.log('PASS: launcher diagnostics reflect current test workflow')

console.log('Finney alpha.20 core-lock regression checks passed.')
