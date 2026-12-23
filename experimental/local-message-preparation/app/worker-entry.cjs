'use strict'

// SOURCE PROPOSAL ONLY. Plain pinned Node entry; never Electron run-as-node.
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { admitWorker } = require('./worker-package')

const timeoutExitCodes = Object.freeze({ IDLE: 64, LIFETIME: 65, OPERATION: 66, SEND: 67 })
let stopOrigin = 'OTHER'

function stop({ normal }) {
  process.exitCode = normal ? 0 :
    Object.hasOwn(timeoutExitCodes, stopOrigin) ? timeoutExitCodes[stopOrigin] : 1
  try { if (process.connected) process.disconnect() } catch (_) { process.exitCode = 1 }
  if (!normal) process.exit(process.exitCode)
  // A successful shutdown response is not OS exit evidence. Normal exit is
  // natural; the coordinator must independently observe this child's exit.
}

function main() {
  const admission = admitWorker(spawnSync)
  const { createWorker } = require('../../two-process-session/worker')
  const { IDLE_TIMEOUT_MS, LIFETIME_MS } = require('../../two-process-session/protocol')
  let created = false
  createWorker({ channel: process, pid: process.pid, onStop: stop,
    onStopOrigin(origin) { stopOrigin = origin },
    setTimer(callback, milliseconds) {
      return setTimeout(callback, milliseconds === IDLE_TIMEOUT_MS ? 180000 :
        milliseconds === LIFETIME_MS ? 600000 : milliseconds)
    },
    async createEndpoint({ endpoint, run, address }) {
      if (created || endpoint !== admission.endpoint || run !== admission.runId ||
          address !== `two-process-${run}-${endpoint}`) throw new Error('ENDPOINT_FAILED')
      created = true
      // The unchanged worker installs its listener before this asynchronous
      // import. Exactly one endpoint and its private state belong to this child.
      const signal = await import(pathToFileURL(admission.signalEntry).href)
      const { createEphemeralClient } = require('../../two-client-session/client')
      const { createArtifactStore } = require('../../message-artifacts/artifact-store')
      const artifactStore = createArtifactStore({ root: admission.artifactRoot,
        network: 'xec-regtest', profile: endpoint })
      const client = await createEphemeralClient({ signal,
        address: signal.ProtocolAddress.new(address, 1), artifactStore })
      return Object.freeze({
        get publicBundle() { return client.publicBundle },
        bindPeer({ address: peer, bundle, expectedIdentityKey }) {
          return client.bindPeer({ address: signal.ProtocolAddress.new(peer, 1), bundle, expectedIdentityKey })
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
