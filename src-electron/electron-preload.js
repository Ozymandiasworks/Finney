/**
 * Finney Electron preload bridge.
 * Keep the renderer's privileged surface deliberately small.
 */

import { contextBridge, ipcRenderer, shell, webUtils } from 'electron'
import signalIpc from './signal-ipc'
import paidSendChannels from './paid-send-channels'

const { channels } = signalIpc
if (process.env.FINNEY_PACKAGED_MAILBOX_PORT && location.href.split('#')[0] === 'finney-testnet://wallet/index.html') {
  contextBridge.exposeInMainWorld('finneyInboxAccess', ipcRenderer.sendSync('finney-inbox-access'))
  const owner = ipcRenderer.sendSync('finney-offline-inbox-owner')
  if (/^ectest:[a-z0-9]{42}$/.test(owner)) contextBridge.exposeInMainWorld('offlineReceiptOwner', owner)
  const host = ipcRenderer.sendSync('finney-online-inbox-owner')
  if (process.platform === 'win32' && /^ectest:[a-z0-9]{42}$/.test(host)) {
    contextBridge.exposeInMainWorld('finneyReplyReview', {
      owner: host,
      read: peer => ipcRenderer.invoke('finney-review-vm-reply', host, peer),
      manageDrive: peer => ipcRenderer.invoke('finney-manage-vm-drive', host, peer),
    })
  }
  if (process.platform === 'win32' && !owner && !host) {
    contextBridge.exposeInMainWorld('finneyContactScan', {
      read: address => ipcRenderer.invoke('finney-scan-vm-contact', address),
      pair: (id, owner, peer) => ipcRenderer.invoke('finney-pair-vm-contact', { id, owner, peer }),
    })
  }
  if (process.platform === 'win32') contextBridge.exposeInMainWorld('pairOfflineInbox', (file, owner, peer, sha256, role) =>
    ipcRenderer.invoke('finney-pair-offline-inbox', { file: webUtils.getPathForFile(file), owner, peer, sha256, role }))
} else if (process.env.FINNEY_TESTNET_BUILD === '1' && process.env.FINNEY_PAIRED_OFFLINE_HISTORY === '1') {
  const owner = process.env.FINNEY_PAIRED_WALLET_ADDRESS || ''
  if (/^ectest:[a-z0-9]{42}$/.test(owner))
    contextBridge.exposeInMainWorld('offlineReceiptOwner', owner)
}

contextBridge.exposeInMainWorld('badge', {
  updateBadge: unread => {
    ipcRenderer.sendSync('update-badge', unread)
  },
  setBadgeCount(count) {
    // Reserved for platform badge support.
  },
})

contextBridge.exposeInMainWorld('url', {
  open: rawUrl => {
    try {
      const url = new URL(rawUrl)
      // Do not allow messages/UI content to invoke file:, custom protocol, or
      // other OS handlers through the Electron bridge.
      if (url.protocol !== 'https:' && url.protocol !== 'http:') {
        console.warn('Blocked unsupported external URL protocol:', url.protocol)
        return
      }
      // This is an explicit user action and opens in the user's system browser;
      // it is not covered by Finney's Electron Tor session.
      shell.openExternal(url.toString())
    } catch (err) {
      console.warn('Blocked invalid external URL')
    }
  },
})

contextBridge.exposeInMainWorld('signal', {
  capabilities: () => ipcRenderer.invoke(channels.capabilities),
  publishProfile: profile => ipcRenderer.invoke(channels.publishProfile, profile),
  setupSession: bundle => ipcRenderer.invoke(channels.setupSession, bundle),
  encrypt: request => ipcRenderer.invoke(channels.encrypt, request),
  decrypt: envelope => ipcRenderer.invoke(channels.decrypt, envelope),
})

if (process.env.FINNEY_TESTNET_BUILD === '1' || process.env.FINNEY_DURABLE_PAID_SEND === '1') {
  contextBridge.exposeInMainWorld('paidSendRecords', {
    challenge: owner => ipcRenderer.invoke(paidSendChannels.challenge, owner),
    authenticate: proof => ipcRenderer.invoke(paidSendChannels.authenticate, proof),
    read: (capability, key) => ipcRenderer.invoke(paidSendChannels.read, capability, key),
    walletInputs: capability => ipcRenderer.invoke(paidSendChannels.walletInputs, capability),
    write: (capability, operations) =>
      ipcRenderer.invoke(paidSendChannels.write, capability, operations),
  })
}
