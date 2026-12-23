const path = require('path')
const { randomBytes } = require('crypto')

function startLocalInbox({ utilityProcess, profile, resources, port, registryPort = Number(port) + 1, onLost }) {
  const token = randomBytes(32).toString('hex')
  const env = {
    FINNEY_LOCAL_RELAY_TOKEN: token,
    FINNEY_RELAY_NETWORK: 'testnet',
    FINNEY_RELAY_PORT: String(port),
    FINNEY_REGISTRY_PORT: String(registryPort),
    FINNEY_LOCAL_RELAY_DATA: path.join(profile, 'message-inbox'),
    FINNEY_LOCAL_RELAY_LOG: path.join(profile, 'message-inbox.log'),
    FINNEY_PAIRED_OUTBOX: path.join(profile, 'paired-outbox'),
  }
  for (const name of ['SystemRoot', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA', 'USERPROFILE',
    'FINNEY_PAIRED_CONTACT_FILE', 'FINNEY_PAIRED_CONFIRMED_INBOX', 'FINNEY_PAIRED_WALLET_ADDRESS',
    'FINNEY_PAIRED_OFFLINE_HISTORY', 'FINNEY_PAIRED_FUNDING_FILE']) {
    if (process.env[name]) env[name] = process.env[name]
  }
  const child = utilityProcess.fork(path.join(resources, 'inbox/local-services/server.js'), [], {
    env, cwd: profile, serviceName: 'Finney local inbox', stdio: 'ignore',
  })
  let available = false
  let closing = false
  const exited = new Promise(resolve => child.once('exit', resolve))
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      child.kill()
      reject(Error('Local inbox startup timed out'))
    }, 20000)
    child.once('message', message => {
      const assigned = port === 0 ? message?.relayPort : Number(port)
      if ((port === 0 ? message?.type : message) !== 'inbox-ready' ||
          !Number.isInteger(assigned) || assigned < 1024 || assigned > 65535) return
      clearTimeout(timeout)
      available = true
      resolve(assigned)
    })
    exited.then(() => {
      clearTimeout(timeout)
      const lost = available && !closing
      available = false
      reject(Error('Local inbox could not start'))
      if (lost) onLost()
    })
  })
  return {
    ready, access: () => available && !closing ? token : '',
    async close() {
      closing = true
      if (available) child.postMessage('close-inbox')
      const timeout = setTimeout(() => child.kill(), 8000)
      try { await exited } finally { clearTimeout(timeout) }
    },
  }
}

module.exports = { startLocalInbox }
