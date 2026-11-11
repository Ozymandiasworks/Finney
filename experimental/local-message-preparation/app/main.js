const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
// Capture only the fixed inspector and packaged-worker launch capabilities before
// closeNativeRoutes seals the general child_process surface.
const { spawnSync, fork } = require('child_process')
const electron = require('electron')
const { app, BrowserWindow, protocol, session, ipcMain, Menu } = electron
const { closeNativeRoutes, guardContents, windowOptions } = require('../../a1/app/guards')
const { validateLaunch, refuse } = require('../../a1/app/policy')
const { createCoordinator } = require('../../two-process-session/coordinator')
const { createPeerBootstrap } = require('./peer-bootstrap')
const { createWorkerLauncher } = require('./worker-package')
const { createShutdown } = require('./shutdown')
const { BASE, DOCUMENT_URL, CHANNEL, ASSETS, CSP, requestAllowed, createPreparation,
  captureConfiguredPreferences, createReadinessEvidence } = require('./policy')

let window, preparation, bootstrap
let closing = false

const shutdown = createShutdown({
  closeAdmission() {
    closing = true
    ipcMain.removeHandler(CHANNEL)
    if (preparation) return preparation.close()
    if (bootstrap) return bootstrap.close()
    // No coordinator/children have been acquired at this startup point.
    return { ok: true, failure: null, children: [], unobservedDirectChildren: 0,
      descendantControl: 'not-established' }
  },
  report(record) {
    // Flush the bounded lifecycle record before exiting. This app-only reporting
    // deadline begins after Task1 cleanup and changes none of its time limits.
    return new Promise((resolve, reject) => {
      let settled = false
      const timer = setTimeout(() => done(new Error('LIFECYCLE_REPORT_UNAVAILABLE')), 10000)
      function done(error) {
        if (settled) return
        settled = true
        clearTimeout(timer)
        if (error) reject(new Error('LIFECYCLE_REPORT_UNAVAILABLE'))
        else resolve()
      }
      try { process.stdout.write(JSON.stringify(record) + '\n', done) }
      catch (_) { done(new Error('LIFECYCLE_REPORT_UNAVAILABLE')) }
    })
  },
  finish({ ok }) { if (ok) app.quit(); else app.exit(1) },
})

// A failed diagnostic stream must not bypass child cleanup or recursively log.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', () => { void shutdown.begin(true) })
}

function closePreparation(event) {
  if (shutdown.mayExit()) return
  if (event && typeof event.preventDefault === 'function') event.preventDefault()
  void shutdown.begin()
}

function fail() {
  void shutdown.begin(true)
  try { process.stderr.write('LOCAL_PREPARATION_UNAVAILABLE\n') } catch (_) {}
}

function inspect(runId, phase) {
  const script = fs.readFileSync(path.join(__dirname, 'inspect-boundary.ps1'), 'utf8')
  const input = '& {\n' + script + "\n} -RunId '" + runId + "' -Phase '" + phase + "'\n"
  const result = spawnSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(input, 'utf16le').toString('base64')], {
      windowsHide: true, encoding: 'utf8', timeout: 10000, maxBuffer: 8192,
      cwd: 'C:\\Windows\\System32',
      env: { SystemRoot: 'C:\\Windows', WINDIR: 'C:\\Windows',
        PSModulePath: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\Modules' },
    })
  if (result.error || result.status !== 0) refuse('BOUNDARY_UNVERIFIED')
  const record = JSON.parse(result.stdout.trim())
  if (record.version !== 1 || record.phase !== phase || record.runId !== runId ||
      record.runRoot !== path.join(BASE, 'runs', runId) || record.outbound !== 'block' ||
      record.outboundAllowRules !== 0) refuse('BOUNDARY_UNVERIFIED')
}

function directoryIdentity(target) {
  const stat = fs.lstatSync(target, { bigint: true })
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n ||
      fs.realpathSync.native(target).toLowerCase() !== target.toLowerCase()) {
    refuse('UNSAFE_RUNTIME_PATH')
  }
  return stat.dev + ':' + stat.ino
}

function guardSession(target, assetsAllowed) {
  target.webRequest.onBeforeRequest((details, callback) => callback({
    cancel: !assetsAllowed || !requestAllowed(details.url, details.method, details.resourceType),
  }))
  target.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  target.setPermissionCheckHandler(() => false)
  target.setDevicePermissionHandler(() => false)
  target.setDisplayMediaRequestHandler((_request, callback) => callback({}))
  target.on('will-download', event => event.preventDefault())
  for (const name of ['resolveHost', 'fetch', 'createInterruptedDownload', 'downloadURL']) {
    if (typeof target[name] === 'function') {
      Object.defineProperty(target, name, { value: () => refuse('CAPABILITY_DENIED'), writable: false, configurable: false })
    }
  }
}

try {
  if (!app.isPackaged || process.platform !== 'win32' || process.arch !== 'x64' ||
      process.versions.electron !== '44.3.0') refuse('PACKAGED_RUNTIME_REQUIRED')
  if (process.argv.length !== 1) refuse('INVALID_LAUNCH')
  validateLaunch(['--profile=client-a'], process.env)
  for (const flag of ['no-sandbox', 'disable-setuid-sandbox', 'disable-web-security',
    'remote-debugging-port', 'remote-debugging-pipe', 'inspect', 'inspect-brk',
    'js-flags', 'load-extension', 'user-data-dir']) {
    if (app.commandLine.hasSwitch(flag)) refuse('UNSAFE_RUNTIME_SWITCH')
  }
  const runId = crypto.randomBytes(16).toString('hex')
  const parents = ['C:\\', 'C:\\FinneyA1Lab', BASE, path.join(BASE, 'runs')]
  const before = parents.map(directoryIdentity)
  inspect(runId, 'before')
  parents.forEach((target, index) => {
    if (directoryIdentity(target) !== before[index]) refuse('RUNTIME_PARENT_CHANGED')
  })
  const runRoot = path.join(BASE, 'runs', runId)
  fs.mkdirSync(runRoot)
  const runIdentity = directoryIdentity(runRoot)
  const chromium = path.join(runRoot, 'chromium')
  const artifacts = path.join(runRoot, 'artifacts')
  fs.mkdirSync(chromium)
  fs.mkdirSync(artifacts)
  inspect(runId, 'after')
  parents.forEach((target, index) => {
    if (directoryIdentity(target) !== before[index]) refuse('RUNTIME_PARENT_CHANGED')
  })
  if (directoryIdentity(runRoot) !== runIdentity) refuse('RUNTIME_ROOT_CHANGED')
  const senderArtifacts = path.join(artifacts, 'client-a')
  const recipientArtifacts = path.join(artifacts, 'client-b')
  fs.mkdirSync(senderArtifacts)
  fs.mkdirSync(recipientArtifacts)
  app.setPath('userData', chromium)
  app.setPath('sessionData', chromium)
  app.enableSandbox()
  for (const flag of ['disable-background-networking', 'disable-component-update',
    'disable-domain-reliability', 'no-proxy-server']) app.commandLine.appendSwitch(flag)
  app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND')
  app.commandLine.appendSwitch('disable-features', 'MediaRouter')
  app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp')
  protocol.registerSchemesAsPrivileged([{ scheme: 'finney-local-prep',
    privileges: { standard: true, secure: true, supportFetchAPI: false, allowServiceWorkers: false } }])
  closeNativeRoutes(electron)
  app.on('web-contents-created', (_event, contents) => guardContents(contents))
  app.on('certificate-error', (event, _contents, _url, _error, _certificate, callback) => {
    event.preventDefault(); callback(false)
  })
  app.on('select-client-certificate', (event, _contents, _url, _certificates, callback) => {
    event.preventDefault(); callback()
  })
  app.on('login', (event, _contents, _details, _authInfo, callback) => {
    event.preventDefault(); callback()
  })
  app.on('open-url', event => event.preventDefault())
  app.on('open-file', event => event.preventDefault())
  app.whenReady().then(async () => {
    if (closing) return
    const localSession = session.fromPartition('finney-local-preparation-' + runId, { cache: false })
    if (localSession.isPersistent()) refuse('PERSISTENT_SESSION_DENIED')
    guardSession(session.defaultSession, false)
    guardSession(localSession, true)
    const assets = new Map(Object.entries(ASSETS).map(([url, [file, type]]) =>
      [url, { bytes: fs.readFileSync(path.join(__dirname, file)), type }]))
    localSession.protocol.handle('finney-local-prep', request => {
      const asset = request.method === 'GET' && assets.get(request.url)
      if (!asset) return new Response(null, { status: 403 })
      return new Response(asset.bytes, { headers: {
        'Content-Type': asset.type, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': CSP,
      } })
    })
    for (const [name, version] of [['@signalapp/libsignal-client', '0.102.1'], ['google-protobuf', '3.19.1']]) {
      if (JSON.parse(fs.readFileSync(path.join(app.getAppPath(), 'node_modules', name, 'package.json'), 'utf8')).version !== version) {
        refuse('UNQUALIFIED_NATIVE_PACKAGE')
      }
    }
    const spawnChild = createWorkerLauncher({ appPath: app.getAppPath(),
      resourcesPath: process.resourcesPath, runId, fork,
      inspectRun: () => inspect(runId, 'retained') })
    bootstrap = createPeerBootstrap({ createCoordinator, spawnChild, runId, onUnavailable: fail })
    const adapter = await bootstrap.start()
    if (closing) { await bootstrap.close(); return }
    preparation = createPreparation({ getWindow: () => window, adapter })
    Menu.setApplicationMenu(null)
    const options = windowOptions(localSession)
    options.title = 'Offline local message preparation'
    options.webPreferences.preload = path.join(__dirname, 'preload.js')
    const configuredPreferences = captureConfiguredPreferences(options.webPreferences)
    window = new BrowserWindow(options)
    window.on('page-title-updated', event => event.preventDefault())
    window.on('close', closePreparation)
    window.once('closed', () => { window = null; closePreparation() })
    window.webContents.on('render-process-gone', fail)
    ipcMain.handle(CHANNEL, (event, request) => preparation.prepare(event, request))
    window.once('ready-to-show', () => {
      if (closing || !window) return
      window.show()
      const prefs = window.webContents.getLastWebPreferences()
      process.stdout.write(JSON.stringify({ event: 'local-preparation-ready', runId,
        electron: process.versions.electron, native: '0.102.1', rendererPersistent: localSession.isPersistent(),
        preferences: createReadinessEvidence(configuredPreferences, prefs) }) + '\n')
    })
    await window.loadURL(DOCUMENT_URL)
  }).catch(fail)
} catch { fail() }

app.on('before-quit', closePreparation)
app.on('window-all-closed', closePreparation)
