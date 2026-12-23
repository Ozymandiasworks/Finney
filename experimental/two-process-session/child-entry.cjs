'use strict'

// UNEXECUTED Windows-native proposal. This entry owns exactly one endpoint.
// It is not an exported product feature or a general process launcher.
const { admitNative } = require('./native-admission')

function stop({ normal }) {
  process.exitCode = normal ? 0 : 1
  try { if (process.connected) process.disconnect() } catch (_) { process.exitCode = 1 }
  if (!normal) {
    // A timed-out native operation cannot be safely cancelled or closed while
    // busy. Terminate this direct process without promising native finalization.
    process.exit(1)
  }
  // Normal path: endpoint closed, response send callback succeeded, IPC closed.
  // Allow natural exit. Only the parent-observed OS 'exit' event confirms exit.
}

function main() {
  const admission = admitNative('child')
  const fs = require('node:fs')
  const path = require('node:path')
  const { pathToFileURL } = require('node:url')
  const { createWorker } = require('./worker')
  let created = false

  createWorker({ channel: process, pid: process.pid, onStop: stop,
    async createEndpoint({ endpoint, run, address }) {
      if (created) throw new Error('ENDPOINT_FAILED')
      created = true // even a failed first creation may never be retried here
      // The worker attaches the IPC listener BEFORE this asynchronous import.
      const signal = await import(pathToFileURL(admission.signalEntry).href)
      const { createEphemeralClient } = require('../two-client-session/client')
      const { createArtifactStore } = require('../message-artifacts/artifact-store')
      const parent = fs.realpathSync.native('C:\\FinneyA1Lab\\fixtures')
      const info = fs.lstatSync('C:\\FinneyA1Lab\\fixtures')
      if (parent.toLowerCase() !== 'c:\\finneya1lab\\fixtures' ||
          !info.isDirectory() || info.isSymbolicLink()) throw new Error('ENDPOINT_FAILED')
      const root = fs.mkdtempSync(path.join(parent, `finney-two-process-${run}-${endpoint}-`))
      const artifactStore = createArtifactStore({ root, network: 'xec-regtest', profile: endpoint })
      const client = await createEphemeralClient({ signal,
        address: signal.ProtocolAddress.new(address, 1), artifactStore })
      // Only the public endpoint facade reaches the worker. Its private state is
      // inside the unchanged client closure and never serialized or exported.
      return Object.freeze({
        get publicBundle() { return client.publicBundle },
        bindPeer({ address: peer, bundle, expectedIdentityKey }) {
          return client.bindPeer({ address: signal.ProtocolAddress.new(peer, 1),
            bundle, expectedIdentityKey })
        },
        prepareText(text) { return client.prepareText(text) },
        readPrepared(id) { return client.readPrepared(id) },
        receive(packet) { return client.receive(packet) },
        close() { return client.close() },
      })
    },
  })
}

if (require.main === module) {
  try { main() } catch (_) { stop({ normal: false }) }
}
