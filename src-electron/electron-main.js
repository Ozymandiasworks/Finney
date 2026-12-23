/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable no-unused-vars */
import {
  app,
  BrowserWindow,
  nativeTheme,
  Tray,
  Menu,
  shell,
  nativeImage,
  ipcMain,
  safeStorage,
  session,
  protocol,
  dialog,
  utilityProcess,
} from 'electron'
import path from 'path'
import fs from 'fs'
import { createHash, randomUUID } from 'node:crypto'
import Badge from 'electron-windows-badge'
import { verifyPrivateStateRuntime, verifySignalRuntime } from './signal-runtime'
import signalIpc from './signal-ipc'
import paidSendIpc from './paid-send-ipc'
import privateState from './private-state'
import testnetUi from './testnet-ui'
import testnetProfile from './testnet-profile'
import inboxService from './local-inbox'
import offlinePairing from './offline-pairing'
import appDocument from './app-document'
import { verifyScannedContact } from '../src/cashweb/relay/contact-file.ts'

const { registerSignalIpc } = signalIpc

// Development test instances may use separate Electron user-data roots so two
// independent Finney identities can run on the same Windows account without
// sharing IndexedDB/LevelDB/session state. Production/default launches keep the
// normal Finney userData path.
const FINNEY_INSTANCE_ID = process.env.FINNEY_INSTANCE_ID || ''
if (FINNEY_INSTANCE_ID && (
  FINNEY_INSTANCE_ID.length > 64 ||
  !/^[A-Za-z0-9]/.test(FINNEY_INSTANCE_ID) ||
  /[^A-Za-z0-9_-]/.test(FINNEY_INSTANCE_ID)
)) {
  throw new Error('Invalid Finney instance ID.')
}
const testnetBuild = process.env.FINNEY_TESTNET_BUILD === '1'
const bundledTestnetUi = testnetBuild && process.env.PROD
const appUrl = bundledTestnetUi ? testnetUi.entry : process.env.APP_URL
if (bundledTestnetUi) {
  protocol.registerSchemesAsPrivileged([{ scheme: testnetUi.scheme, privileges: {
    standard: true, secure: true, supportFetchAPI: true,
  } }])
}
if (FINNEY_INSTANCE_ID || testnetBuild) {
  const defaultUserData = app.getPath('userData')
  const networkDirectory = testnetBuild ? defaultUserData + '.testnet' : defaultUserData
  const directory = FINNEY_INSTANCE_ID ? networkDirectory + '-' + FINNEY_INSTANCE_ID : networkDirectory
  app.setPath('userData', directory)
  if (testnetBuild) app.setPath('sessionData', directory)
  console.log(
    `Finney isolated profile: ${app.getPath('userData')}`,
  )
}

// Chromium's single-instance lock is scoped after the isolated userData path is
// selected, allowing Test-A and Test-B to coexist while still preventing two
// copies of the same identity store from opening accidentally.
const isSingleInstance = app.requestSingleInstanceLock()
if (!isSingleInstance) {
  console.warn(
    `Another Finney instance${
      FINNEY_INSTANCE_ID ? ` (${FINNEY_INSTANCE_ID})` : ''
    } is already running; check the Windows system tray.`,
  )
  app.quit()
}

try {
  if (
    process.platform === 'win32' &&
    nativeTheme.shouldUseDarkColors === true
  ) {
    fs.unlinkSync(path.join(app.getPath('userData'), 'DevTools Extensions'))
  }
  // eslint-disable-next-line no-empty
} catch (_) {}

/**
 * Set `__statics` path to static files in production;
 * The reason we are setting it here is that the path needs to be evaluated at runtime
 */
if (process.env.PROD) {
  global.__statics = __dirname
}

function getIconPNGPath() {
  // NOTE: This use to be platform specific, and may need to be again in the future.
  return path.join(__dirname, '../icons/linux-512x512.png')
}

let mainWindow
let tray
let windowsBadgeUpdater
let paidSendAccess
let localInbox
let readingReply = false
let driveOperation = Promise.resolve()
function withDrive(operation) {
  const result = driveOperation.then(operation)
  driveOperation = result.catch(() => {})
  return result
}
const packagedMailboxPort = process.env.FINNEY_PACKAGED_MAILBOX_PORT
function hostReplyContext(settings, profile) {
  const review = __non_webpack_require__(path.join(process.resourcesPath, 'inbox/local-services/host-reply-review.js'))
  return { review, settings, profile, chain: review.walletChain((url, options) => session.defaultSession.fetch(url, options)),
    relay: review.localTransferRelay(Number(packagedMailboxPort)) }
}
if (bundledTestnetUi && packagedMailboxPort) {
  const admitted = appDocument.createAppDocumentAdmission({ getWebContents: () => mainWindow?.webContents, appUrl })
  ipcMain.on('finney-inbox-access', event => {
    event.returnValue = admitted(event) ? localInbox?.access() || '' : ''
  })
  ipcMain.on('finney-offline-inbox-owner', event => {
    event.returnValue = admitted(event) && process.env.FINNEY_PAIRED_OFFLINE_HISTORY === '1'
      ? process.env.FINNEY_PAIRED_WALLET_ADDRESS || '' : ''
  })
  ipcMain.on('finney-online-inbox-owner', event => {
    event.returnValue = admitted(event) && process.env.FINNEY_PAIRED_OFFLINE_HISTORY === '0'
      ? process.env.FINNEY_PAIRED_WALLET_ADDRESS || '' : ''
  })
  if (process.platform === 'win32') {
    const profile = app.getPath('userData')
    let scan
    const available = event => admitted(event) && new URL(event.senderFrame.url).hash === '#/add-contact' &&
      !process.env.FINNEY_PAIRED_OFFLINE_HISTORY && !offlinePairing.read(profile)
    const select = async (event, title, message, buttons, detail) => {
      if (!available(event)) return -1
      const answer = await dialog.showMessageBox(mainWindow, {
        type: 'question', title, message, detail,
        buttons: ['Cancel', ...buttons], cancelId: 0, defaultId: 0, noLink: true,
      })
      return available(event) ? answer.response - 1 : -1
    }
    ipcMain.handle('finney-scan-vm-contact', (event, owner) => withDrive(async () => {
      if (!available(event) || !/^ectest:[a-z0-9]{42}$/.test(owner)) throw Error('Open Add Contact in an unpaired wallet.')
      scan = undefined
      const { review } = hostReplyContext(null, profile)
      if (await review.vmDrive.read(profile)) throw Error('Restore the previously selected optical drive first.')
      const machine = await review.vmDrive.chooseMachine(names => select(event, 'Scan offline contact',
        'Which VM is displaying its public contact code?', names,
        'Finney reads one screen image from the selected network-disabled VM.'))
      if (!machine || !available(event)) return null
      const { readQr } = __non_webpack_require__(path.join(process.resourcesPath, 'inbox/contact-reader/decode.cjs'))
      const text = await review.vmDrive.readSelectedCode(profile, machine, readQr)
      if (!available(event)) return null
      const peer = verifyScannedContact(text)
      if (owner === peer) throw Error('Choose the other wallet’s public contact.')
      const id = randomUUID()
      scan = { id, owner, peer, bytes: Buffer.from(text, 'utf8'), machine, frame: event.senderFrame }
      return { id, text }
    }))
    ipcMain.handle('finney-pair-vm-contact', (event, { id, owner, peer }) => withDrive(async () => {
      const current = scan
      if (!available(event) || !current || current.id !== id || current.frame !== event.senderFrame ||
          current.owner !== owner || current.peer !== peer) throw Error('Scan and review this contact again.')
      const context = hostReplyContext(null, profile)
      const { review } = context
      if (await review.vmDrive.read(profile)) throw Error('Restore the previously selected optical drive first.')
      const drive = await review.selectVmDrive(current.machine, (message, buttons, detail) =>
        select(event, 'Offline VM delivery', message, buttons, detail))
      if (!drive) return null
      const fingerprint = createHash('sha256').update(current.bytes).digest('hex')
      const saved = await offlinePairing.saveScannedHost(profile, current, async () =>
        await select(event, 'Pair with an offline wallet', 'Pair as the host and deliver your public contact?', ['Pair inbox'],
          'Your receiving address: ' + owner + '\nPaired contact: ' + peer + '\nContact fingerprint: ' + fingerprint +
          '\n\n' + current.machine.name + ' · ' + drive.controller + ' ' + drive.port + ':' + drive.device +
          ' · ' + drive.medium + '\n\nThe guest can review your public contact on the delivery disc. Reopen this wallet to use the paired chat controls.') === 0,
        () => available(event))
      if (!saved) return null
      scan = undefined
      try {
        if (!admitted(event) || new URL(event.senderFrame.url).hash !== '#/add-contact') return 'paired'
        const settings = offlinePairing.read(profile)
        await review.checkPair(settings, owner, peer)
        await review.vmDrive.connect(profile, current.machine, drive, settings, peer)
        await review.deliverToConnectedVm({ ...context, settings })
        return 'delivered'
      } catch {
        console.warn('Finney saved the host pairing but could not deliver its public contact.')
        return 'paired'
      }
    }))
  }
  if (process.platform === 'win32') ipcMain.handle('finney-manage-vm-drive', (event, owner, peer) => withDrive(async () => {
    const profile = app.getPath('userData')
    const settings = offlinePairing.read(profile)
    const allowed = () => admitted(event) && settings?.FINNEY_PAIRED_OFFLINE_HISTORY === '0' &&
      settings.FINNEY_PAIRED_CONTACT_FILE === process.env.FINNEY_PAIRED_CONTACT_FILE &&
      offlinePairing.read(profile)?.FINNEY_PAIRED_CONTACT_FILE === settings.FINNEY_PAIRED_CONTACT_FILE
    if (!allowed()) throw Error('Open the paired conversation.')
    const context = hostReplyContext(settings, profile)
    const { review } = context
    const select = async (message, buttons, detail = '') => {
      const answer = await dialog.showMessageBox(mainWindow, { title: 'Offline VM delivery', type: 'question',
        message, detail, buttons: ['Cancel', ...buttons], cancelId: 0, defaultId: 0, noLink: true })
      return allowed() ? answer.response - 1 : -1
    }
    return review.manageVmDrive({ ...context, owner, peer }, select)
  }))
  if (process.platform === 'win32') ipcMain.handle('finney-review-vm-reply', async (event, owner, peer) => {
    if (!admitted(event) || readingReply) throw Error('Wallet review unavailable')
    const profile = app.getPath('userData')
    const settings = offlinePairing.read(profile)
    if (settings?.FINNEY_PAIRED_OFFLINE_HISTORY !== '0' || settings.FINNEY_PAIRED_WALLET_ADDRESS !== owner ||
        settings.FINNEY_PAIRED_CONTACT_FILE !== process.env.FINNEY_PAIRED_CONTACT_FILE ||
        !/^ectest:[a-z0-9]{42}$/.test(peer)) throw Error('Open the paired conversation on the host')
    const runtime = path.join(process.resourcesPath, 'inbox')
    const context = hostReplyContext(settings, profile)
    const { review } = context
    const { readQr } = __non_webpack_require__(path.join(runtime, 'contact-reader/decode.cjs'))
    readingReply = true
    try {
      await review.checkPair(settings, owner, peer)
      const text = await review.readVmCode(profile, async names => {
        const answer = await dialog.showMessageBox(mainWindow, {
          type: 'question', title: 'Review offline reply', message: 'Which VM is displaying the signed reply code?',
          detail: 'Finney will read one frame from the selected VM and check the exact fee. The VM stays offline.',
          buttons: ['Cancel', ...names], cancelId: 0, defaultId: 0, noLink: true,
        })
        return admitted(event) ? answer.response - 1 : -1
      }, readQr)
      if (!text || !admitted(event)) return null
      return await review.approvePairedReply({ ...context, owner, peer, text }, async quote => {
        if (!admitted(event)) return false
        const answer = await dialog.showMessageBox(mainWindow, {
          type: 'question', title: 'Review signed reply', message: 'Submit this signed reply to eCash testnet?',
          detail: 'From: ' + peer + '\nTo: ' + owner + '\n\nStamp: ' + quote.stampTestXec + ' test XEC' +
            '\nMiner fee: ' + quote.feeTestXec + ' test XEC\nStamp plus fee: ' + quote.totalTestXec +
            ' test XEC\nTransaction: ' + quote.txid,
          buttons: ['Cancel', 'Submit to testnet'], cancelId: 0, defaultId: 0, noLink: true,
        })
        return answer.response === 1 && admitted(event) && offlinePairing.read(profile)?.FINNEY_PAIRED_CONTACT_FILE === settings.FINNEY_PAIRED_CONTACT_FILE
      })
    } finally { readingReply = false }
  })
  if (process.platform === 'win32') ipcMain.handle('finney-pair-offline-inbox', (event, selection) => withDrive(async () => {
    if (!admitted(event)) throw Error('Wallet page required')
    return offlinePairing.choose(app.getPath('userData'), selection, async ({ owner, peer, role, folder }) => {
      const host = role === 'host'
      const result = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: host ? 'Pair with an offline wallet' : 'Pair offline inbox',
        message: host ? 'Use this wallet as the online host for this contact?' : 'Use this contact for offline paid messages?',
        detail: 'Your receiving address: ' + owner + '\nPaired contact: ' + peer + '\nInbox folder: ' + folder +
          (host ? '\n\nOn reopening, this wallet will queue paid messages for this contact and check payments on testnet. This replaces any earlier pairing for this profile.' :
            '\n\nOn reopening, this wallet will read encrypted messages, payment receipts and funding updates from this folder. This replaces any earlier offline pairing for this profile.'),
        buttons: ['Cancel', 'Pair inbox'], defaultId: 0, cancelId: 0,
      })
      return result.response === 1 && admitted(event)
    })
  }))
}
const nativeIconSmall = nativeImage
  .createFromPath(getIconPNGPath())
  .resize({ width: 16, height: 16 })
const nativeIcon = nativeImage.createFromPath(getIconPNGPath())

// Privacy-by-design transport: all external renderer HTTP(S) and WebSocket
// traffic is forced through a SOCKS5 Tor proxy. There is intentionally no
// direct-network fallback. Localhost remains direct for the development relay
// and Quasar dev server.
const TOR_PROXY = process.env.FINNEY_TOR_PROXY || 'socks5://127.0.0.1:9050'

function isSafeExternalHttpUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch (_) {
    return false
  }
}

async function configurePrivacyTransport() {
  await session.defaultSession.setProxy({
    mode: 'fixed_servers',
    proxyRules: TOR_PROXY,
    proxyBypassRules: '<local>',
  })

  console.log(`Finney privacy transport configured: ${TOR_PROXY}`)
}

function createWindow() {
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Open Finney',
      click: function () {
        mainWindow.show()
      },
    },
    {
      label: 'Quit Finney',
      click: function () {
        mainWindow.destroy()
        app.quit()
      },
    },
  ])

  tray = new Tray(nativeIconSmall)
  tray.setContextMenu(contextMenu)
  tray.setToolTip(
    FINNEY_INSTANCE_ID ? `Finney (${FINNEY_INSTANCE_ID})` : 'Finney',
  )

  mainWindow = new BrowserWindow({
    width: 1000,
    height: 600,
    icon: nativeIcon,
    useContentSize: true,
    title: FINNEY_INSTANCE_ID ? `Finney (${FINNEY_INSTANCE_ID})` : 'Finney',
    webPreferences: {
      preload: path.resolve(__dirname, process.env.QUASAR_ELECTRON_PRELOAD),
      contextIsolation: true,
      nodeIntegration: true,
      enableRemoteModule: true,
    },
  })

  if (paidSendAccess) {
    const contents = mainWindow.webContents
    contents.on('did-start-navigation', details => {
      if (details.isMainFrame && !details.isSameDocument) {
        paidSendAccess.revoke(contents.mainFrame)
      }
    })
  }

  windowsBadgeUpdater = new Badge(mainWindow, {})


  let forceQuit = false
  app.on('before-quit', function () {
    forceQuit = true
  })

  mainWindow.loadURL(appUrl)

  mainWindow.on('close', function (event) {
    if (forceQuit) {
      return
    }
    event.preventDefault()
    mainWindow.hide()
  })

  mainWindow.on('closed', () => {
    mainWindow = null
  })

  const openExternalNavigation = url => {
    if (!isSafeExternalHttpUrl(url)) {
      console.warn('Blocked unsupported external navigation')
      return
    }
    shell.openExternal(url).catch(() => {
      console.warn('Unable to open external navigation')
    })
  }

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternalNavigation(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (url !== e.sender.getURL()) {
      e.preventDefault()
      openExternalNavigation(url)
    }
  })
}

app.on('second-instance', (event, commandLine, workingDirectory) => {
  // Someone tried to run a second instance, we should focus our window.
  if (mainWindow) {
    mainWindow.show()
    mainWindow.focus()
  }
})

registerSignalIpc({
  ipcMain,
  getWebContents: () => mainWindow && mainWindow.webContents,
  appUrl,
})

if (isSingleInstance && (testnetBuild || process.env.FINNEY_DURABLE_PAID_SEND === '1')) {
  paidSendAccess = paidSendIpc.registerPaidSendIpc({
    ipcMain,
    getWebContents: () => mainWindow && mainWindow.webContents,
    appUrl,
    openStore: () => privateState.createPrivateStateStore({
      location: path.join(app.getPath('userData'), 'paid-send'),
      safeStorage,
    }),
  })
  let closingPaidSend = false
  let paidSendClosed = false
  app.on('before-quit', event => {
    if (paidSendClosed) return
    event.preventDefault()
    if (closingPaidSend) return
    closingPaidSend = true
    Promise.all([paidSendAccess.close(), localInbox?.close()]).then(() => {
      paidSendClosed = true
      app.quit()
    }, () => {
      console.error('Unable to close protected paid-send storage')
      app.exit(1)
    })
  })
}

app.whenReady().then(async () => {
  const signalSmoke = process.env.FINNEY_SIGNAL_RUNTIME_SMOKE === '1'
  let smokeStep = 'Signal library'
  try {
    if (!isSingleInstance) return
    if (signalSmoke) {
      await verifySignalRuntime()
      smokeStep = 'protected message storage'
      await verifyPrivateStateRuntime({
        tempRoot: app.getPath('temp'),
        safeStorage,
      })
      console.log('Finney native messaging and storage check passed')
      app.quit()
      return
    }
    if (bundledTestnetUi && process.platform === 'win32') {
      try {
        if (!testnetProfile.prepareTestnetProfile(app, safeStorage)) return
      } catch {
        dialog.showErrorBox('Finney Testnet', 'Windows could not verify protected storage for this wallet profile. Close Finney and reopen it under the same Windows account.')
        app.quit()
        return
      }
    }
    await configurePrivacyTransport()
    if (bundledTestnetUi) testnetUi.registerTestnetUi(session.defaultSession.protocol, __dirname)
    if (bundledTestnetUi && packagedMailboxPort) {
      if (process.platform === 'win32') Object.assign(process.env, offlinePairing.read(app.getPath('userData')))
      localInbox = inboxService.startLocalInbox({ utilityProcess, profile: app.getPath('userData'),
        resources: process.resourcesPath, port: packagedMailboxPort,
        onLost: () => { mainWindow?.destroy(); app.quit() } })
      try { await localInbox.ready } catch {
        dialog.showErrorBox('Finney Testnet', 'Finney could not open its local inbox. Check whether another wallet is using the local inbox ports, then reopen Finney.')
        app.quit()
        return
      }
      if (process.platform === 'win32' && process.env.FINNEY_PAIRED_OFFLINE_HISTORY === '0') {
        const profile = app.getPath('userData')
        let busy = false
        async function checkReceipts() {
          if (busy || readingReply) return
          busy = true
          try {
            const settings = offlinePairing.read(profile)
            if (settings?.FINNEY_PAIRED_OFFLINE_HISTORY === '0' && settings.FINNEY_PAIRED_CONTACT_FILE === process.env.FINNEY_PAIRED_CONTACT_FILE) {
              const context = hostReplyContext(settings, profile)
              await context.review.collectPendingReplies(context)
              await context.review.prepareWalletDeliveries(context)
              await withDrive(() => context.review.deliverToConnectedVm(context))
            }
          } catch { console.warn('Finney could not finish checking receipts and preparing offline deliveries.') }
          finally { busy = false }
        }
        void checkReceipts()
        const timer = setInterval(checkReceipts, 30000)
        timer.unref()
        app.once('before-quit', () => clearInterval(timer))
      }
    }
    createWindow()
  } catch (error) {
    if (signalSmoke) {
      console.error('Finney runtime check failed in ' + smokeStep + ': ' + error.message)
      app.exit(1)
      return
    }
    console.error('Unable to initialize Finney desktop')
    app.quit()
  }
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

app.on('activate', () => {
  if (mainWindow === null) {
    createWindow()
  }
})
