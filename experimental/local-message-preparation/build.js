const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { requireGuest } = require('../a1/guest')
const { restrictFuses, verifyFuses } = require('../a1/fuses')
const { NODE: workerNode, MANIFEST: workerManifestName, WORKER_PACKAGE_TEXT, WORKER_SOURCES,
  validateManifest: validateWorkerManifest, verifyWorkerTree } = require('./app/worker-package')

const root = path.resolve(__dirname, '../..')
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
let phase = 'ADMISSION'
const refuse = (code = 'LOCAL_BUILD_UNAVAILABLE') => {
  const error = new Error('LOCAL_BUILD_UNAVAILABLE')
  error.code = code
  throw error
}

function inspect(target, directory) {
  const stat = fs.lstatSync(target)
  if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile()) ||
      fs.realpathSync.native(target).toLowerCase() !== path.resolve(target).toLowerCase()) refuse()
  return stat
}

function ancestors(target) {
  for (let current = path.resolve(target); ; current = path.dirname(current)) {
    inspect(current, true)
    if (current === path.dirname(current)) break
  }
}

function freshDirectory(target) {
  ancestors(path.dirname(target))
  fs.mkdirSync(target)
  inspect(target, true)
}

function ensureParents(target, base) {
  const relative = path.relative(base, target)
  if (relative.startsWith('..') || path.isAbsolute(relative)) refuse()
  let current = base
  for (const part of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, part)
    try { fs.mkdirSync(current) } catch (error) { if (error.code !== 'EEXIST') throw error }
    inspect(current, true)
  }
}

function walk(directory, callback, budget = { files: 0, bytes: 0 }, depth = 0, skipModules = false) {
  if (depth > 32) refuse()
  inspect(directory, true)
  for (const name of fs.readdirSync(directory)) {
    if (skipModules && name === 'node_modules') continue
    const target = path.join(directory, name)
    const stat = fs.lstatSync(target)
    if (stat.isDirectory()) walk(target, callback, budget, depth + 1, skipModules)
    else {
      inspect(target, false)
      if (++budget.files > 50000 || (budget.bytes += stat.size) > 2147483648) refuse()
      callback(target)
    }
  }
}

function installedPackage(name, from) {
  if (!/^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(name)) refuse()
  for (let current = from; ; current = path.dirname(current)) {
    const modules = path.join(current, 'node_modules')
    const candidate = path.join(modules, ...name.split('/'))
    try {
      ancestors(candidate)
      inspect(path.join(candidate, 'package.json'), false)
      return candidate
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (current === root) break
    if (path.dirname(current) === current || !current.startsWith(root + path.sep)) refuse()
  }
  refuse()
}


function within(base, target) {
  const relative = path.relative(base, path.resolve(target))
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) refuse('BUILD_PATH_ESCAPE')
  return path.resolve(target)
}

function moveFresh(base, source, destination, directory) {
  source = within(base, source)
  destination = within(base, destination)
  ancestors(path.dirname(source))
  ancestors(path.dirname(destination))
  inspect(source, directory)
  try { fs.lstatSync(destination); refuse('BUILD_PATH_EXISTS') } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  fs.renameSync(source, destination)
  inspect(destination, directory)
}

function loadArchiveTools() {
  const pins = {
    'app-builder-lib/package.json': 'ca2b535c42b9d0b17219fa142c2e02de7e8185eeb466492eeac0ff383353f87c',
    'app-builder-lib/out/asar/asar.js': '37c04e751fffab2725d46b5392b885092efc72a3b8fb79315473c7e7e308c47b',
    'app-builder-lib/out/asar/asarUtil.js': '9b62fdce3e3e48d3009cbe8931442e8cea60db46ca880d52984b65a14e693a85',
    'app-builder-lib/out/util/appFileCopier.js': '813ba401c2f67ba5722303e69ec990bae19114629eee7175912fc1668a89ca8c',
    'app-builder-lib/out/asar/integrity.js': 'dd47968208c3667ee15f70a4f5fa41d960f73e27aff5af228e38f78d18cf4cef',
    'builder-util/package.json': '8f392be596bc0df354a069564eafd82e41a7234211224c433b092e99aa32f11f',
    'builder-util/out/fs.js': '196fee541399e61a2a955b5adf2326ae967fa9dd884648c3a40851ecc58c8aab',
  }
  for (const [relative, expected] of Object.entries(pins)) {
    const file = path.join(root, 'node_modules', relative)
    ancestors(path.dirname(file))
    inspect(file, false)
    if (hash(fs.readFileSync(file)) !== expected) refuse('ARCHIVE_TOOL_PIN_MISMATCH')
  }
  const toolRoot = path.join(root, 'node_modules/app-builder-lib')
  if (JSON.parse(fs.readFileSync(path.join(toolRoot, 'package.json'), 'utf8')).version !== '23.3.3') {
    refuse('ARCHIVE_TOOL_VERSION_MISMATCH')
  }
  const { AsarPackager } = require(path.join(toolRoot, 'out/asar/asarUtil.js'))
  const { readAsar } = require(path.join(toolRoot, 'out/asar/asar.js'))
  if (typeof AsarPackager !== 'function' || typeof AsarPackager.prototype.pack !== 'function' ||
      typeof readAsar !== 'function') refuse('ARCHIVE_API_UNSUPPORTED')
  return { AsarPackager, readAsar, pins }
}

function stageFiles(application, sourceHashes) {
  const metadata = new Map()
  walk(application, file => {
    const relative = path.relative(application, file).replaceAll(path.sep, '/')
    if (!Object.hasOwn(sourceHashes, relative) || hash(fs.readFileSync(file)) !== sourceHashes[relative]) {
      refuse('STAGED_FILE_MISMATCH')
    }
    metadata.set(file, fs.lstatSync(file))
  })
  if (metadata.size !== Object.keys(sourceHashes).length) refuse('STAGED_FILE_MISSING')
  return metadata
}

async function verifyArchive(tools, archive, application, sourceHashes) {
  ancestors(path.dirname(archive))
  inspect(archive, false)
  const filesystem = await tools.readAsar(archive)
  const entries = new Set()
  function visit(node, parents = [], depth = 0) {
    if (depth > 32 || !node || typeof node !== 'object' || node.link != null) refuse('ARCHIVE_TREE_UNSAFE')
    if (node.files) {
      for (const [name, child] of Object.entries(node.files)) {
        if (!name || name === '.' || name === '..' || /[\\/:]/.test(name)) refuse('ARCHIVE_ENTRY_UNSAFE')
        visit(child, [...parents, name], depth + 1)
      }
    } else {
      const relative = parents.join('/')
      if (!Object.hasOwn(sourceHashes, relative) || entries.has(relative) || entries.size >= 50000) {
        refuse('ARCHIVE_ENTRY_UNEXPECTED')
      }
      entries.add(relative)
    }
  }
  visit(filesystem.header)
  if (entries.size !== Object.keys(sourceHashes).length) refuse('ARCHIVE_ENTRY_MISSING')
  let unpacked = 0
  for (const relative of entries) {
    const original = path.join(application, relative)
    inspect(original, false)
    const info = filesystem.getFile(path.normalize(relative), false)
    if (info.link != null || info.size !== fs.statSync(original).size ||
        hash(await filesystem.readFile(path.normalize(relative))) !== sourceHashes[relative]) {
      refuse('ARCHIVE_FILE_MISMATCH')
    }
    if (relative.startsWith('node_modules/')) {
      const physical = path.join(archive + '.unpacked', relative)
      ancestors(path.dirname(physical))
      inspect(physical, false)
      if (info.unpacked !== true || hash(fs.readFileSync(physical)) !== sourceHashes[relative]) {
        refuse('UNPACKED_FILE_MISMATCH')
      }
      unpacked++
    }
  }
  stageFiles(application, sourceHashes)
  return { entries: entries.size, unpacked, allSourceHashesMatched: true }
}

async function preserveAndCompile(context, destination, application, sourceHashes, tools) {
  const packageRoot = within(destination, path.join(destination, 'package/win-unpacked'))
  if (path.resolve(context.appOutDir).toLowerCase() !== packageRoot.toLowerCase() ||
      !context.packager || !context.packager.info || !context.packager.info.cancellationToken) {
    refuse('PACKAGER_CONTEXT_UNSUPPORTED')
  }
  ancestors(packageRoot)
  const resources = within(destination, path.join(packageRoot, 'resources'))
  ancestors(resources)
  const archive = path.join(resources, 'app.asar')
  const filtered = path.join(destination, 'filtered-package-evidence')
  freshDirectory(filtered)
  const filteredHashes = {}
  inspect(archive, false)
  filteredHashes['app.asar'] = hash(fs.readFileSync(archive))
  walk(archive + '.unpacked', file => {
    filteredHashes['app.asar.unpacked/' +
      path.relative(archive + '.unpacked', file).replaceAll(path.sep, '/')] = hash(fs.readFileSync(file))
  })
  fs.writeFileSync(path.join(filtered, 'hashes.json'), JSON.stringify(filteredHashes, null, 2) + '\n', { flag: 'wx' })
  phase = 'PRESERVE_FILTERED_ARCHIVE'
  moveFresh(destination, archive, path.join(filtered, 'app.asar'), false)
  moveFresh(destination, archive + '.unpacked', path.join(filtered, 'app.asar.unpacked'), true)
  const temporary = path.join(destination, 'compiled-archive')
  freshDirectory(temporary)
  const metadata = stageFiles(application, sourceHashes)
  const files = [...metadata.keys()].sort()
  const writer = new tools.AsarPackager(application, temporary, { smartUnpack: false }, file => {
    const relative = path.relative(application, file).replaceAll(path.sep, '/')
    return relative.startsWith('node_modules/')
  })
  phase = 'COMPILE_EXACT_ARCHIVE'
  await writer.pack([{ src: application, destination: path.join(temporary, 'app'), files, metadata }],
    context.packager)
  phase = 'VERIFY_COMPILED_ARCHIVE'
  await verifyArchive(tools, path.join(temporary, 'app.asar'), application, sourceHashes)
  phase = 'INSTALL_EXACT_ARCHIVE'
  moveFresh(destination, path.join(temporary, 'app.asar'), archive, false)
  moveFresh(destination, path.join(temporary, 'app.asar.unpacked'), archive + '.unpacked', true)
  phase = 'VERIFY_FINAL_ARCHIVE'
  const verification = await verifyArchive(tools, archive, application, sourceHashes)
  fs.writeFileSync(path.join(destination, 'archive-verification.json'), JSON.stringify({
    compiler: 'app-builder-lib@23.3.3/AsarPackager', toolPins: tools.pins,
    sourceHashes, filteredHashes, ...verification,
  }, null, 2) + '\n', { flag: 'wx' })
  return verification
}

async function build() {
  requireGuest('offline')
  if (process.version !== 'v24.19.0' || process.argv.length !== 3 ||
      !/^[0-9a-f]{32}$/.test(process.argv[2])) refuse()
  const buildId = process.argv[2]
  const outputBase = path.join(root, 'dist', 'local-message-preparation', 'builds')
  ancestors(root)
  ensureParents(outputBase, root)
  const destination = path.join(outputBase, buildId)
  freshDirectory(destination)
  const application = path.join(destination, 'application')
  freshDirectory(application)
  const sourceHashes = {}
  const copy = (source, relative) => {
    inspect(source, false)
    const bytes = fs.readFileSync(source)
    const target = path.join(application, relative)
    ensureParents(path.dirname(target), application)
    fs.writeFileSync(target, bytes, { flag: 'wx' })
    sourceHashes[relative.replaceAll(path.sep, '/')] = hash(bytes)
  }
  const store = path.join(root, 'experimental/message-artifacts/artifact-store.js')
  if (hash(fs.readFileSync(store)) !== 'f732d30f262562ce4310c20e3beaf7eca93f40f2de78bd8ab71a3e3c5ba951fa') refuse()
  for (const file of ['main.js', 'policy.js', 'peer-bootstrap.js', 'shutdown.js', 'worker-package.js',
    'worker-entry.cjs', 'preload.js', 'renderer.js', 'index.html', 'style.css', 'inspect-boundary.ps1']) {
    copy(path.join(__dirname, 'app', file), path.join('experimental/local-message-preparation/app', file))
  }
  copy(path.join(__dirname, 'app/package.json'), 'package.json')
  for (const file of ['guards.js', 'policy.js']) {
    copy(path.join(root, 'experimental/a1/app', file), path.join('experimental/a1/app', file))
  }
  copy(store, 'experimental/message-artifacts/artifact-store.js')
  const peerSources = {
    'experimental/two-client-session/client.js': '2f9f086d1ead79a6cf1b4b952ee5848128413924d304a15072d3af62cb7a9615',
    'experimental/two-client-session/memory-state.js': 'c54f23996575ac99b7d743f40736f96e5fce1d339c2363ed394c03704a955009',
    'experimental/two-client-session/text-payload.js': '44a78f22c27119d802718960b3a93bb80ebb5149953394bc1df2250388323e12',
    'experimental/two-client-session/preparation-adapter.js': '6e7611bce27d8c21e1b1043e6fc9e5ddaf70cb41f4197231bc59bfa210edc97a',
    'src-electron/signal-profile.js': '01d07e43270d7b54294c10de91d9ef1e5471f9b4540d4e2e0e7d187306e1b4dc',
    'src-electron/signal-profile-bundle.js': '9cee6fbd64e985def5301b158071608710f6b5c32eb031c1d67acc27043f261d',
    'src-electron/signal-store.js': '704c4fa169d868322b3566c6d7851de538d9009937f2c11ac24a54234771bbc5',
    'src/cashweb/relay/relay_pb.js': 'c1a5d30cd8a760f03415f27f31336b09fa1faa1f5dbd3997fb2edde26b8ed800',
  }
  for (const [relative, expectedHash] of Object.entries(peerSources)) {
    const source = path.join(root, relative)
    inspect(source, false)
    if (hash(fs.readFileSync(source)) !== expectedHash) refuse('PEER_SOURCE_PIN_MISMATCH')
    copy(source, relative)
  }

  // Task1 source is an input, not replaced by a new coordinator or worker.
  const processSources = {
    'experimental/two-process-session/coordinator.js': '8f04df2bdb8f3c21324446554b2a699656bc2c22cfd32fa5c8d6de8565ee54b4',
    'experimental/two-process-session/protocol.js': '47bb568e6a3d1194e254f2d0451dafc2547ba5ada07e794cbe22c86dddcb1570',
    'experimental/two-process-session/worker.js': 'b268c0f9510a0d7eaca81a0c0fc9f57dbc689cb45ec251bd3b0d1cd5c6bc8a34',
  }
  for (const [relative, expectedHash] of Object.entries(processSources)) {
    const source = path.join(root, relative)
    inspect(source, false)
    if (hash(fs.readFileSync(source)) !== expectedHash) refuse('PROCESS_SOURCE_PIN_MISMATCH')
    copy(source, relative)
  }

  const modules = path.join(root, 'node_modules')
  const signalRoot = installedPackage('@signalapp/libsignal-client', root)
  const expected = {
    'package.json': 'b5783355faf7bdd221067b6b9cc305a96e72a14501c123c8910d7e675da186a1',
    'dist/index.js': 'b37a4474bb084db142241fae74c2dfb74bd89441946f75ebc90f1b44b2cd1ce1',
    'dist/index.d.ts': '049566a537ee60337af8ab40a5098d29dd2b1654711301cda564a70c01230688',
    'prebuilds/win32-x64/@signalapp+libsignal-client.node': '6532d45c189d37da4ef74a5b87c094951b7044d0f4061132d9ce5cd484d65cef',
  }
  for (const [file, expectedHash] of Object.entries(expected)) {
    const target = path.join(signalRoot, file)
    inspect(target, false)
    if (hash(fs.readFileSync(target)) !== expectedHash) refuse()
  }
  const protobufRoot = installedPackage('google-protobuf', root)
  for (const [file, expectedHash] of Object.entries({
    'package.json': 'fd1817b0624ef2a24e7047ef52f80d2fff92e70ebec9c21b741f2db1427900ce',
    'google-protobuf.js': '672a0347d37893167aacede618ebc1987908c010ce118fe8b9a0691129f2c009',
  })) {
    const target = path.join(protobufRoot, file)
    inspect(target, false)
    if (hash(fs.readFileSync(target)) !== expectedHash) refuse('PROTOBUF_PIN_MISMATCH')
  }
  const electronRoot = installedPackage('electron', root)
  if (JSON.parse(fs.readFileSync(path.join(electronRoot, 'package.json'))).version !== '44.3.0') refuse()
  const dependencies = []
  const visited = new Set()
  const semver = require('semver')
  function includePackage(directory, expectedName, range) {
    const relative = path.relative(modules, directory)
    if (relative.startsWith('..') || path.isAbsolute(relative)) refuse()
    const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json'), 'utf8'))
    if (manifest.name !== expectedName || !semver.satisfies(manifest.version, range)) refuse()
    if (visited.has(directory)) return
    if (visited.size >= 32) refuse()
    visited.add(directory)
    dependencies.push({ path: path.relative(root, directory).replaceAll(path.sep, '/'),
      name: manifest.name, version: manifest.version,
      packageSha256: hash(fs.readFileSync(path.join(directory, 'package.json'))) })
    walk(directory, file => {
      const local = path.relative(directory, file).replaceAll(path.sep, '/')
      if (local.startsWith('prebuilds/') && !local.startsWith('prebuilds/win32-x64/')) return
      copy(file, path.relative(root, file))
    }, undefined, 0, true)
    for (const [name, requested] of Object.entries({ ...manifest.dependencies, ...manifest.optionalDependencies })) {
      includePackage(installedPackage(name, directory), name, requested)
    }
    for (const [name, requested] of Object.entries(manifest.peerDependencies || {})) {
      includePackage(installedPackage(name, directory), name, requested)
    }
  }
  includePackage(signalRoot, '@signalapp/libsignal-client', '0.102.1')
  includePackage(protobufRoot, 'google-protobuf', '3.19.1')

  // Plain Node cannot load ASAR. Stage a separate, exact physical worker closure
  // and bind its complete manifest to bytes inside the verified application ASAR.
  // No runtime, dependency or loose-checkout fallback is permitted.
  if (process.execPath.toLowerCase() !== workerNode.path.toLowerCase()) refuse('WORKER_NODE_PATH_MISMATCH')
  ancestors(path.dirname(workerNode.path))
  if (inspect(workerNode.path, false).nlink !== 1 ||
      hash(fs.readFileSync(workerNode.path)) !== workerNode.sha256) refuse('WORKER_NODE_PIN_MISMATCH')
  const workerStage = path.join(destination, 'worker')
  freshDirectory(workerStage)
  const workerHashes = {}
  for (const relative of Object.keys(sourceHashes).sort()) {
    if (relative === 'package.json') continue // worker gets its fixed CommonJS scope below
    if (!WORKER_SOURCES.includes(relative) && !relative.startsWith('node_modules/')) continue
    const source = path.join(application, relative)
    inspect(source, false)
    const bytes = fs.readFileSync(source)
    if (hash(bytes) !== sourceHashes[relative]) refuse('WORKER_SOURCE_MISMATCH')
    const target = path.join(workerStage, relative)
    ensureParents(path.dirname(target), workerStage)
    fs.writeFileSync(target, bytes, { flag: 'wx' })
    workerHashes[relative] = sourceHashes[relative]
  }
  fs.writeFileSync(path.join(workerStage, 'package.json'), WORKER_PACKAGE_TEXT, { flag: 'wx' })
  workerHashes['package.json'] = hash(WORKER_PACKAGE_TEXT)
  const workerManifest = validateWorkerManifest({ version: 1, purpose: 'finney-local-preparation-workers',
    buildId, node: { ...workerNode }, files: workerHashes })
  const workerManifestBytes = Buffer.from(JSON.stringify(workerManifest, null, 2) + '\n')
  const workerManifestHash = hash(workerManifestBytes)
  fs.writeFileSync(path.join(workerStage, workerManifestName), workerManifestBytes, { flag: 'wx' })
  fs.writeFileSync(path.join(application, workerManifestName), workerManifestBytes, { flag: 'wx' })
  sourceHashes[workerManifestName] = workerManifestHash
  verifyWorkerTree(workerStage, workerManifest)
  function installWorkerTree(packageRoot) {
    verifyWorkerTree(workerStage, workerManifest)
    const targetRoot = path.join(packageRoot, 'resources/finney-worker')
    freshDirectory(targetRoot)
    walk(workerStage, source => {
      const relative = path.relative(workerStage, source).replaceAll(path.sep, '/')
      const expectedHash = relative === workerManifestName ? workerManifestHash : workerHashes[relative]
      const bytes = fs.readFileSync(source)
      if (!expectedHash || hash(bytes) !== expectedHash) refuse('WORKER_STAGE_MISMATCH')
      const target = path.join(targetRoot, relative)
      ensureParents(path.dirname(target), targetRoot)
      fs.writeFileSync(target, bytes, { flag: 'wx' })
    })
    verifyWorkerTree(targetRoot, workerManifest)
    if (hash(fs.readFileSync(path.join(targetRoot, workerManifestName))) !== workerManifestHash) refuse('WORKER_MANIFEST_MISMATCH')
  }
  phase = 'LOAD_ARCHIVE_TOOLS'
  const tools = loadArchiveTools()
  let archiveVerification
  const { build: packageApplication, Platform, Arch } = require('electron-builder')
  phase = 'PACKAGE_ELECTRON_SHELL'
  await packageApplication({
    projectDir: root, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never',
    config: {
      appId: 'org.finney.experimental.localpreparation', productName: 'Offline local message preparation',
      electronVersion: '44.3.0', electronDist: path.join(electronRoot, 'dist'),
      directories: { app: application, output: path.join(destination, 'package') },
      files: ['**/*'], asar: true, asarUnpack: ['node_modules/**/*'],
      npmRebuild: false, nodeGypRebuild: false, buildDependenciesFromSource: false,
      forceCodeSigning: false, publish: [],
      win: { executableName: 'FinneyLocalPreparation', signAndEditExecutable: false },
      afterPack: async context => {
        archiveVerification = await preserveAndCompile(context, destination, application, sourceHashes, tools)
        phase = 'INSTALL_VERIFIED_WORKER_CLOSURE'
        installWorkerTree(context.appOutDir)
        phase = 'RESTRICT_FUSES'
        const executable = path.join(context.appOutDir, 'FinneyLocalPreparation.exe')
        fs.writeFileSync(executable, restrictFuses(fs.readFileSync(executable)))
        verifyFuses(fs.readFileSync(executable))
      },
    },
  })
  phase = 'VERIFY_PACKAGE_CLOSURE'
  if (!archiveVerification || !archiveVerification.allSourceHashesMatched) refuse('ARCHIVE_NOT_VERIFIED')
  const packageRoot = path.join(destination, 'package/win-unpacked')
  const files = {}
  walk(packageRoot, file => {
    files[path.relative(packageRoot, file).replaceAll(path.sep, '/')] = hash(fs.readFileSync(file))
  })
  if (!files['FinneyLocalPreparation.exe'] || !files['resources/app.asar']) refuse()
  for (const [relative, expectedHash] of Object.entries(sourceHashes)) {
    if (relative.startsWith('node_modules/') &&
        files['resources/app.asar.unpacked/' + relative] !== expectedHash) refuse()
  }
  for (const [relative, expectedHash] of Object.entries({ ...workerHashes, [workerManifestName]: workerManifestHash })) {
    if (files['resources/finney-worker/' + relative] !== expectedHash) refuse('WORKER_PACKAGE_MISMATCH')
  }
  verifyWorkerTree(path.join(packageRoot, 'resources/finney-worker'), workerManifest)
  fs.writeFileSync(path.join(destination, 'package-hashes.json'), JSON.stringify({
    buildId, node: process.version, electron: '44.3.0', libsignal: '0.102.1',
    worker: { relativeRoot: 'resources/finney-worker', manifestSha256: workerManifestHash, manifest: workerManifest },
    dependencies, sourceHashes, files, archiveVerification, archiveToolPins: tools.pins, signed: false, tested: false, publish: false,
  }, null, 2) + '\n', { flag: 'wx' })
}

build().catch(error => {
  const code = typeof error.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(error.code) ? error.code : 'UNCLASSIFIED'
  process.stderr.write(JSON.stringify({ event: 'local-build-failed', phase, code }) + '\nLOCAL_BUILD_UNAVAILABLE\n')
  process.exitCode = 1
})
