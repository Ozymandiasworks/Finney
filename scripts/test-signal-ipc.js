const assert = require('assert')
const { channels, registerSignalIpc } = require('../src-electron/signal-ipc')

const handlers = new Map()
const appUrl = 'file:///finney/index.html'
const mainFrame = { url: `${appUrl}#/contacts` }
const sender = { mainFrame }
const event = { sender, senderFrame: mainFrame }
registerSignalIpc({
  ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
  getWebContents: () => sender,
  appUrl,
})

assert.strictEqual(handlers.size, 5)
const capabilities = handlers.get(channels.capabilities)
assert.deepStrictEqual(capabilities(event), {
  enabled: false,
  version: 0,
})
assert.throws(() => capabilities({ ...event, sender: {} }), /Untrusted/)
assert.throws(() => capabilities({ sender }), /Untrusted/)
assert.throws(
  () => capabilities({ sender, senderFrame: { url: appUrl } }),
  /Untrusted/,
)

mainFrame.url = 'file:///finney/other.html'
assert.throws(() => capabilities(event), /Untrusted/)
mainFrame.url = appUrl

for (const channel of [
  channels.publishProfile,
  channels.setupSession,
  channels.encrypt,
  channels.decrypt,
]) {
  assert.throws(() => handlers.get(channel)(event), /not enabled/)
}
console.log('PASS: Signal IPC is main-document-bound and disabled')
