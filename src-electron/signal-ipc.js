const { createAppDocumentAdmission } = require('./app-document')

const channels = {
  capabilities: 'finney:signal:capabilities',
  publishProfile: 'finney:signal:publish-profile',
  setupSession: 'finney:signal:setup-session',
  encrypt: 'finney:signal:encrypt',
  decrypt: 'finney:signal:decrypt',
}

function registerSignalIpc({ ipcMain, getWebContents, appUrl }) {
  const admitted = createAppDocumentAdmission({ getWebContents, appUrl })
  const assertTrustedSender = event => {
    if (!admitted(event)) throw new Error('Untrusted Signal IPC sender')
  }

  ipcMain.handle(channels.capabilities, event => {
    assertTrustedSender(event)
    return { enabled: false, version: 0 }
  })

  for (const channel of [
    channels.publishProfile,
    channels.setupSession,
    channels.encrypt,
    channels.decrypt,
  ]) {
    ipcMain.handle(channel, event => {
      assertTrustedSender(event)
      throw new Error('Signal messaging is not enabled')
    })
  }
}

module.exports = { channels, registerSignalIpc }
