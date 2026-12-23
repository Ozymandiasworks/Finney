'use strict'

const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const asar = require('asar')
const { normalizeBuildText } = require('./windows-build-text.cjs')

// The renderer is bundled by Quasar. These are the main process packages
// that Electron still loads at runtime, including its Windows native modules.
const external = ['@signalapp/libsignal-client', 'bitcore-lib-xec', 'level', 'electron-windows-badge', 'ws', 'google-protobuf', 'chronik-client']

function copyInstalledPackages(project, destination, names = external) {
  const modules = fs.realpathSync(path.join(project, 'node_modules'))
  const copied = new Set()
  function copy(name, parent, optional = false) {
    // Some installed packages share a name with a Node built-in (e.g. buffer).
    // Look up the physical npm installation even for those dependencies.
    const search = createRequire(path.join(parent, 'package.json')).resolve.paths('level')
    const directory = search.map(root => path.join(root, name))
      .find(dir => fs.existsSync(path.join(dir, 'package.json')))
    if (!directory && optional) return
    if (!directory) throw Error('Missing installed package ' + name)
    const relative = path.relative(modules, fs.realpathSync(directory))
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw Error('Package outside the wallet installation: ' + name)
    }
    if (copied.has(relative)) return
    copied.add(relative)
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
    fs.cpSync(directory, path.join(destination, relative), {
      recursive: true, filter(file) {
        if (file === directory) return true
        if (path.basename(file) === 'node_modules') return false
        if (fs.lstatSync(file).isSymbolicLink()) throw Error('Linked package file: ' + file)
        return true
      },
    })
    const optionalDeps = manifest.optionalDependencies || {}
    for (const child of Object.keys({ ...manifest.dependencies, ...manifest.peerDependencies, ...optionalDeps })) {
      copy(child, directory, Object.hasOwn(optionalDeps, child) || Boolean(manifest.peerDependenciesMeta?.[child]?.optional))
    }
  }
  for (const name of names) copy(name, project)
  return copied.size
}

async function applyWindowsBranding(project, destination) {
  const branding = path.join(project, 'tooling', 'windows-branding')
  const icons = path.join(destination, 'resources', 'icons')
  const ico = path.join(icons, 'icon.ico')
  fs.copyFileSync(path.join(branding, 'icon.ico'), ico)
  // The regular main process uses this file for both the window and the tray.
  fs.copyFileSync(path.join(branding, 'icon.png'), path.join(icons, 'linux-512x512.png'))

  const { version } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'))
  const numericVersion = version.split(/[-+]/, 1)[0]
  const name = 'Finney Secure Terminal'
  const args = [
    path.join(destination, 'FinneyA1.exe'),
    '--set-file-version', numericVersion, '--set-product-version', numericVersion,
    '--set-version-string', 'FileVersion', version,
    '--set-version-string', 'ProductVersion', version,
    '--set-version-string', 'FileDescription', name,
    '--set-version-string', 'ProductName', name,
    '--set-version-string', 'InternalName', 'FinneyA1',
    '--set-version-string', 'OriginalFilename', 'FinneyA1.exe',
    '--set-version-string', 'CompanyName', '',
    '--set-icon', ico,
  ]
  const builder = createRequire(require.resolve('app-builder-lib/package.json'))
  await builder('builder-util').executeAppBuilder(['rcedit', '--args', JSON.stringify(args)])
}

const runtimeFiles = new Set([
  'chrome_100_percent.pak', 'chrome_200_percent.pak', 'd3dcompiler_47.dll',
  'dxcompiler.dll', 'dxil.dll', 'ffmpeg.dll', 'FinneyA1.exe', 'icudtl.dat',
  'LICENSE', 'LICENSES.chromium.html', 'resources.pak', 'snapshot_blob.bin',
  'v8_context_snapshot.bin', 'version', 'vk_swiftshader_icd.json', 'vk_swiftshader.dll',
  'vulkan-1.dll', 'resources/default_app.asar',
])

async function assemble(build, destination, template) {
  const project = path.resolve(__dirname, '..')
  const original = fs.realpathSync(template)
  const runtimeVersion = fs.readFileSync(path.join(original, 'version'), 'utf8').trim()
  const manifest = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf8'))
  assert.equal(runtimeVersion, manifest.devDependencies.electron, 'Electron template version mismatch')
  for (const file of runtimeFiles) {
    assert(fs.lstatSync(path.join(original, file)).isFile(), 'Missing runtime file ' + file)
  }
  fs.cpSync(original, destination, { recursive: true, filter(file) {
    const relative = path.relative(original, file).split(path.sep).join('/')
    if (['', 'locales', 'resources'].includes(relative)) return fs.lstatSync(file).isDirectory()
    return (runtimeFiles.has(relative) || /^locales\/[\w-]+\.pak$/.test(relative)) &&
      fs.lstatSync(file).isFile()
  } })
  const resources = path.join(destination, 'resources')
  const writeInboxScript = (source, relative) => {
    const file = path.join(resources, 'inbox', relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, normalizeBuildText(fs.readFileSync(source)))
  }
  for (const file of [
    'local-services/server.js', 'local-services/mailbox-store.js', 'local-services/paid-message-transfer.js',
    'local-services/transfer-message.js', 'local-services/host-reply-review.js',
    'local-services/paid-submission.cjs', 'local-services/settle-reply.js',
    'local-services/prepare-paired-disc.js', 'local-services/read-testnet-funding.js', 'local-services/export-public-contact.js', 'local-services/offline-vm-drive.js',
    'scripts/local-development-token.js', 'src/utils/network-services.js', 'src/utils/testnet-funding.js',
    'src/cashweb/relay/relay_pb.js', 'src/cashweb/signed_payload/payload_pb.js',
  ]) writeInboxScript(path.join(project, file), file)
  fs.cpSync(path.join(project, 'src-electron/icons'), path.join(resources, 'icons'), { recursive: true })
  const reader = path.join(project, 'tooling/windows-contact-reader')
  writeInboxScript(path.join(reader, 'make-iso.ps1'), 'local-services/make-iso.ps1')
  const readerResources = path.join(resources, 'inbox/contact-reader')
  writeInboxScript(path.join(reader, 'decode.cjs'), 'contact-reader/decode.cjs')
  const packages = copyInstalledPackages(project, path.join(resources, 'node_modules')) +
    copyInstalledPackages(reader, path.join(readerResources, 'node_modules'), ['jsqr', 'pngjs', '@zxing/library'])
  const archive = path.join(resources, 'app.asar')
  await asar.createPackageWithOptions(build, archive, { globOptions: { ignore: '**/*.map' } })
  if (!asar.extractFile(archive, 'index.html').equals(fs.readFileSync(path.join(build, 'index.html')))) {
    throw Error('Packaged wallet entry point differs from the fresh build')
  }
  await applyWindowsBranding(project, destination)
  console.log('Packaged wallet with ' + packages + ' installed runtime packages')
}

async function packageWindows(build, destination, template) {
  fs.mkdirSync(destination)
  await assemble(build, destination, template)
}

if (require.main === module) {
  packageWindows(process.argv[2], process.argv[3], process.argv[4]).catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}
