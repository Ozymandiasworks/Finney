'use strict'

// UNEXECUTED WINDOWS-NATIVE INTEGRATION FIXTURE — SOURCE PROPOSAL ONLY.
// Run only after OM's process-boundary decision and Builder integration in the
// already admitted disposable offline Windows x64 lab. Never in this chat host.
const assert = require('node:assert/strict')
const path = require('node:path')
const { fork } = require('node:child_process')
const { admitNative } = require('../native-admission')

async function main() {
  // Before endpoint/native imports or fork; repeats the existing admission pins.
  const { sourceRoot } = admitNative('coordinator')
  const { createCoordinator } = require('../coordinator')
  const childEntry = path.join(sourceRoot, 'experimental/two-process-session/child-entry.cjs')
  const coordinator = createCoordinator({
    spawnChild() {
      // Exactly one Node inherited IPC channel per direct child. No shell, TCP,
      // HTTP, debugger flags, detached process or inherited stdio data channel.
      return fork(childEntry, [], { execPath: process.execPath, execArgv: [],
        cwd: sourceRoot, env: { ...process.env },
        stdio: ['ignore', 'ignore', 'ignore', 'ipc'], serialization: 'json',
        detached: false, windowsHide: true })
    },
  })

  let cleanup
  let exchangeVerified = false
  try {
    assert.deepEqual(await coordinator.start(), { ok: true })
    const first = await coordinator.exchange('client-a', '\uFEFFOffline process A to B: hello \u{1f30e}')
    assert.equal(first.ok, true)
    assert.equal(first.verified, true)
    assert.equal(first.nativeType, 3) // native PreKey; no legacy relay enum mapping
    const reply = await coordinator.exchange('client-b', 'Offline process B to A: reply')
    assert.equal(reply.ok, true)
    assert.equal(reply.verified, true)
    assert.equal(reply.nativeType, 2) // native Whisper
    // Exact recipient equality is checked inside the coordinator before either
    // result above. The coordinator forwards only reopened committed ciphertext.
    exchangeVerified = true
  } finally {
    cleanup = await coordinator.close()
    if (!exchangeVerified || !cleanup.ok) {
      // In particular, retain an unconfirmed-direct-child report on failure.
      // This contains only bounded lifecycle metadata, never payload/error text.
      process.stderr.write(JSON.stringify({ fixture: 'offline-two-process-session',
        ok: false, cleanup }) + '\n')
    }
  }

  assert.equal(cleanup.ok, true)
  assert.equal(cleanup.children.length, 2)
  assert.equal(cleanup.unobservedDirectChildren, 0)
  assert.notEqual(cleanup.children[0].pid, cleanup.children[1].pid)
  for (const child of cleanup.children) {
    assert.notEqual(child.pid, process.pid)
    assert.equal(child.shutdownAcknowledged, true)
    assert.equal(child.exitObserved, true) // OS event, not shutdown acknowledgement
    assert.equal(child.exitCode, 0)
    assert.equal(child.signal, null)
    assert.equal(child.terminationRequested, false)
  }
  // Metadata only, after verified text AND observed graceful direct-child exits.
  process.stdout.write(JSON.stringify({ fixture: 'offline-two-process-session',
    ok: true, exchanges: 2, directChildExitObserved: true,
    descendantControl: 'not-established' }) + '\n')
}

if (require.main === module) {
  main().catch(() => {
    // No stack, payload, bundle, key, private record or native error logging.
    process.stderr.write('TWO_PROCESS_FIXTURE_FAILED\n')
    process.exitCode = 1
  })
}
