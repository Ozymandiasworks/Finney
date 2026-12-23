'use strict'

const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const { normalizeBuildText } = require('./windows-build-text.cjs')

const project = path.resolve(__dirname, '..')
const buildInputs = [
  'src', 'src-electron', 'src-capacitor', 'src-pwa', 'public', 'local_modules',
  '.babelrc', '.editorconfig', '.eslintignore', '.eslintrc.js', '.postcssrc.js',
  '.prettierrc.json', 'babel.config.js', 'app-icon.png', 'package.json', 'yarn.lock',
  'quasar.conf.js', 'quasar.extensions.json', 'tsconfig.json', 'tsconfig.eslint.json',
  'scripts/local-development-token.js',
]

function buildWindows(output) {
  assert.equal(process.platform, 'win32', 'Build on Windows')
  assert.equal(process.versions.node.split('.')[0], '24', 'Use Node 24')
  assert(output && !fs.existsSync(output), 'Pass a new absolute output directory')
  assert(path.isAbsolute(output), 'Pass a new absolute output directory')
  const template = process.env.FINNEY_WINDOWS_RUNTIME_TEMPLATE
  assert(template && path.isAbsolute(template), 'Set FINNEY_WINDOWS_RUNTIME_TEMPLATE to the approved Electron runtime')
  const modules = fs.realpathSync(path.join(project, 'node_modules'))
  const temporary = fs.realpathSync.native(os.tmpdir())
  const source = fs.mkdtempSync(path.join(temporary, 'finney-paid-build-'))
  const dependencies = path.join(source, 'node_modules')
  const env = {
    ...process.env,
    FINNEY_TESTNET_BUILD: '1',
    FINNEY_LOCAL_TEST_INDEXER: '0',
    FINNEY_PACKAGED_MAILBOX_PORT: process.env.FINNEY_PACKAGED_MAILBOX_PORT || '32747',
    FINNEY_WINDOWS_PACKAGE_BUILD: '1',
  }
  delete env.FINNEY_LOCAL_RELAY_TOKEN
  delete env.FINNEY_SIMULATED_PORT

  try {
    for (const input of buildInputs) {
      fs.cpSync(path.join(project, input), path.join(source, input), {
        recursive: true,
        filter: file => !['node_modules', '.git', '.quasar', 'dist'].includes(path.basename(file)),
      })
    }
    // Git archives and Windows checkouts can disagree on source text bytes.
    // Canonicalize compiler inputs and copied vendored text in the scratch tree.
    for (const entry of fs.readdirSync(source, {
      recursive: true, withFileTypes: true,
    })) {
      if (!entry.isFile()) continue
      const file = path.join(entry.parentPath, entry.name)
      const bytes = fs.readFileSync(file)
      const normalized = normalizeBuildText(bytes)
      if (normalized !== bytes) fs.writeFileSync(file, normalized)
    }
    fs.symlinkSync(modules, dependencies, 'junction')
    execFileSync(process.execPath, [
      // Keep Quasar's absolute loader paths under the staged node_modules.
      '--preserve-symlinks', '--preserve-symlinks-main',
      path.join(dependencies, '@quasar/app-webpack/bin/quasar'),
      'build', '-m', 'electron', '--skip-pkg',
    ], { cwd: source, env, stdio: 'inherit' })
    fs.mkdirSync(output)
    execFileSync(process.execPath, [
      path.join(__dirname, 'package-xec-testnet-windows.cjs'),
      path.join(source, 'dist/electron/UnPackaged'),
      path.join(output, 'Finney-Testnet'),
      template,
    ], { cwd: project, env, stdio: 'inherit' })
  } finally {
    assert.equal(path.dirname(fs.realpathSync.native(source)), temporary)
    if (fs.existsSync(dependencies)) fs.unlinkSync(dependencies)
    fs.rmSync(source, { recursive: true, maxRetries: 5, retryDelay: 200 })
  }
}

buildWindows(process.argv[2])
