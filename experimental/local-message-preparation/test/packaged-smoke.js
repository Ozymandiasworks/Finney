require('../../a1/guest').requireGuest('offline')

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { spawn } = require('child_process')
const { verifyFuses } = require('../../a1/fuses')

function refuse() { throw new Error('PACKAGE_QUALIFICATION_UNAVAILABLE') }

async function main() {
  const buildId = process.argv[2]
  if (process.version !== 'v24.19.0' || process.argv.length !== 3 || !/^[0-9a-f]{32}$/.test(buildId)) refuse()
  const root = path.resolve(__dirname, '../../..')
  const destination = path.join(root, 'dist/local-message-preparation/builds', buildId)
  const packageRoot = path.join(destination, 'package/win-unpacked')
  const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
  const manifestBytes = fs.readFileSync(path.join(destination, 'package-hashes.json'))
  if (manifestBytes.length > 16777216) refuse()
  const manifest = JSON.parse(manifestBytes)
  if (manifest.buildId !== buildId || manifest.electron !== '44.3.0' ||
      manifest.libsignal !== '0.102.1' || !manifest.files ||
      Object.keys(manifest.files).length > 50000) refuse()
  for (const [relative, expected] of Object.entries(manifest.files)) {
    if (!/^[a-zA-Z0-9@+_. /-]+$/.test(relative) ||
        relative.split('/').some(part => !part || part === '.' || part === '..') ||
        !/^[0-9a-f]{64}$/.test(expected)) refuse()
    const file = path.join(packageRoot, relative)
    const stat = fs.lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() ||
        fs.realpathSync.native(file).toLowerCase() !== file.toLowerCase() ||
        hash(fs.readFileSync(file)) !== expected) refuse()
  }
  const executable = path.join(packageRoot, 'FinneyLocalPreparation.exe')
  if (!manifest.files['FinneyLocalPreparation.exe'] || !manifest.files['resources/app.asar']) refuse()
  const native = 'resources/app.asar.unpacked/node_modules/@signalapp/libsignal-client/prebuilds/win32-x64/@signalapp+libsignal-client.node'
  if (manifest.files[native] !== '6532d45c189d37da4ef74a5b87c094951b7044d0f4061132d9ce5cd484d65cef') refuse()
  verifyFuses(fs.readFileSync(executable))
  const evidence = path.join('C:\\FinneyA1Lab\\evidence', 'local-preparation-' + crypto.randomBytes(16).toString('hex'))
  fs.mkdirSync(evidence)
  const output = fs.openSync(path.join(evidence, 'stdout.txt'), 'wx')
  const errors = fs.openSync(path.join(evidence, 'stderr.txt'), 'wx')
  const child = spawn(executable, [], { cwd: 'C:\\FinneyA1Lab', env: { ...process.env },
    windowsHide: false, stdio: ['ignore', 'pipe', 'pipe'] })
  const record = { buildId, executableSha256: manifest.files['FinneyLocalPreparation.exe'],
    asarSha256: manifest.files['resources/app.asar'], processId: child.pid,
    ready: null, exitCode: null, status: 'RUNNING_MANUAL_CHECKS_REQUIRED',
    limits: 'No automated UI-positive, native seal/open, observer/egress, storage-crash or retention acceptance' }
  let bytes = 0, text = '', overflow = false, timedOut = false, saved = false
  function save() {
    if (saved) return
    saved = true
    fs.fsyncSync(output); fs.fsyncSync(errors)
    fs.closeSync(output); fs.closeSync(errors)
    fs.writeFileSync(path.join(evidence, 'result.json'), JSON.stringify(record, null, 2) + '\n', { flag: 'wx' })
    console.log(JSON.stringify({ evidence, ...record }))
  }
  child.stdout.on('data', chunk => {
    bytes += chunk.length
    if (bytes > 65536) { overflow = true; return }
    if (!saved) fs.writeSync(output, chunk)
    text += chunk.toString('utf8')
    for (const line of text.split(/\r?\n/).slice(0, -1)) {
      try {
        const value = JSON.parse(line)
        if (value.event === 'local-preparation-ready') record.ready = value
      } catch {}
    }
  })
  child.stderr.on('data', chunk => {
    bytes += chunk.length
    if (bytes > 65536) { overflow = true; return }
    if (!saved) fs.writeSync(errors, chunk)
  })
  const timer = setTimeout(() => {
    timedOut = true
    record.status = 'INCONCLUSIVE_TIMEOUT_PROCESS_NOT_TERMINATED'
    process.exitCode = 1
    save()
    child.unref()
    child.stdout.unref()
    child.stderr.unref()
  }, 300000)
  child.on('error', () => {
    clearTimeout(timer)
    record.status = 'LAUNCH_FAILED'
    save()
    process.exitCode = 1
  })
  child.on('close', code => {
    clearTimeout(timer)
    if (timedOut) return
    record.exitCode = code
    record.status = overflow ? 'INCONCLUSIVE_OUTPUT_LIMIT' :
      code === 0 && record.ready ? 'NORMAL_CLOSE_OBSERVED_MANUAL_CHECKS_REQUIRED' : 'STARTUP_OR_EXIT_FAILED'
    save()
    if (code !== 0 || !record.ready || overflow) process.exitCode = 1
  })
  console.log('Use synthetic text, observe the local result, then close the owned window normally. External observations remain required.')
}

main().catch(() => { process.stderr.write('PACKAGE_QUALIFICATION_UNAVAILABLE\n'); process.exitCode = 1 })
