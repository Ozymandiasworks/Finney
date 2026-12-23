'use strict'

const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs/promises')
const { randomUUID } = require('node:crypto')
const exec = require('node:util').promisify(require('node:child_process').execFile)

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const imageName = /^[0-9a-f-]{36}\.iso$/
async function execute(args) {
  const binary = path.join(process.env.ProgramFiles, 'Oracle', 'VirtualBox', 'VBoxManage.exe')
  return (await exec(binary, args, { windowsHide: true, timeout: 20000, encoding: 'utf8' })).stdout
}

async function chooseMachine(select) {
  const inventory = await execute(['list', 'runningvms'])
  const machines = Array.from(inventory.matchAll(/^"([^"\r\n]+)" \{([0-9a-f-]{36})\}\r?$/gmi), m => ({ name: m[1], id: m[2] }))
  if (!machines.length) throw Error('Open the offline wallet VM.')
  return machines[await select(machines.map(machine => machine.name))]
}

async function inspect(id) {
  assert(uuid.test(id))
  const info = await execute(['showvminfo', id, '--machinereadable'])
  const adapters = Array.from(info.matchAll(/^nic(\d+)="([^"]+)"\r?$/gm))
  if (!/^VMState="running"\r?$/m.test(info) || !adapters.length ||
      adapters.some(match => match[2] !== 'none') || /^"?SharedFolderName/m.test(info)) {
    throw Error('Use a running VM with disabled network adapters and no shared folders.')
  }
  const fields = new Map(Array.from(info.matchAll(/^"([^"\r\n]+)"="([^"\r\n]*)"\r?$/gm),
    m => [m[1], m[2].replace(/\\\\/g, '\\')]))
  const drives = []
  for (const [key, medium] of fields) {
    const match = /^(.+)-(\d+)-(\d+)$/.exec(key)
    if (!match || !(medium === 'emptydrive' || path.isAbsolute(medium) && path.extname(medium).toLowerCase() === '.iso')) continue
    const [, controller, port, device] = match
    const mediumId = fields.get(controller + '-ImageUUID-' + port + '-' + device)
    if (medium !== 'emptydrive' && !uuid.test(mediumId)) continue
    drives.push({ controller, port, device, medium, mediumId: mediumId || '' })
  }
  return drives
}

async function readCode(profile, select, decode) {
  const machine = await chooseMachine(select)
  if (!machine) return null
  return readSelectedCode(profile, machine, decode)
}

async function readSelectedCode(profile, machine, decode) {
  await inspect(machine.id)
  const directory = await fs.mkdtemp(path.join(profile, 'vm-screen-'))
  const image = path.join(directory, 'frame.png')
  try {
    await execute(['controlvm', machine.id, 'screenshotpng', image])
    await inspect(machine.id)
    return await decode(image)
  } finally {
    await fs.rm(image, { force: true })
    await fs.rmdir(directory)
  }
}

const config = profile => path.join(profile, 'offline-vm-drive.json')
const directory = profile => path.join(profile, 'vm-media')
async function read(profile) {
  try { return JSON.parse(await fs.readFile(config(profile), 'utf8')) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}
async function save(profile, state) {
  const temp = config(profile) + '.' + randomUUID()
  try {
    await fs.writeFile(temp, JSON.stringify(state), { flag: 'wx' })
    await fs.rename(temp, config(profile))
  } finally { await fs.rm(temp, { force: true }) }
}
async function slot(state) {
  const drive = (await inspect(state.id)).find(d => d.controller === state.controller && d.port === state.port && d.device === state.device)
  if (!drive) throw Error('The selected optical drive is unavailable.')
  return drive
}
const original = (state, drive) => drive.medium === state.original && drive.mediumId === state.originalId
function mounted(profile, drive, image) {
  return !!image && imageName.test(image.file) && path.normalize(drive.medium).toLowerCase() ===
    path.join(directory(profile), image.file).toLowerCase()
}
async function attach(state, medium) {
  await execute(['storageattach', state.id, '--storagectl', state.controller, '--port', state.port,
    '--device', state.device, '--type', 'dvddrive', '--medium', medium])
}
async function forgetImage(profile, image) {
  if (!image || !imageName.test(image.file)) return
  const file = path.join(directory(profile), image.file)
  // VirtualBox refuses to close media still in use by a VM.
  try { await execute(['closemedium', 'dvd', file]); await fs.unlink(file) } catch {}
}
async function connect(profile, machine, drive, settings, guest) {
  if (await read(profile)) throw Error('An offline drive is already connected.')
  const state = { id: machine.id, name: machine.name, controller: drive.controller, port: drive.port, device: drive.device,
    original: drive.medium, originalId: drive.mediumId, owner: settings.FINNEY_PAIRED_WALLET_ADDRESS, guest,
    card: path.basename(settings.FINNEY_PAIRED_CONTACT_FILE) }
  assert(original(state, await slot(state)))
  await fs.mkdir(directory(profile), { recursive: true })
  await save(profile, state)
  return state
}

async function reconcile(profile, state) {
  let drive = await slot(state)
  if (state.pending) {
    if (!mounted(profile, drive, state.pending)) {
      if (!(state.current ? mounted(profile, drive, state.current) : original(state, drive))) throw Error('Optical medium changed.')
      assert(imageName.test(state.pending.file))
      await attach(state, path.join(directory(profile), state.pending.file))
      drive = await slot(state)
      if (!mounted(profile, drive, state.pending)) throw Error('Could not verify the attached delivery disc.')
    }
    const previous = state.current
    state.current = state.pending
    delete state.pending
    await save(profile, state)
    await forgetImage(profile, previous)
  } else if (!(state.current ? mounted(profile, drive, state.current) : original(state, drive))) {
    throw Error('The VM optical medium changed outside Finney.')
  }
}
async function present(profile, state, fingerprint, write) {
  await reconcile(profile, state)
  if (state.current?.fingerprint === fingerprint) return false
  const file = randomUUID() + '.iso'
  await write(path.join(directory(profile), file))
  state.pending = { file, fingerprint }
  await save(profile, state)
  await reconcile(profile, state)
  return true
}
async function restore(profile, state) {
  const current = await slot(state)
  if (!original(state, current)) {
    if (!mounted(profile, current, state.current) && !mounted(profile, current, state.pending)) throw Error('Another optical medium is attached.')
    assert(state.original === 'emptydrive' || uuid.test(state.originalId))
    await attach(state, state.originalId || 'emptydrive')
    if (!original(state, await slot(state))) throw Error('Could not verify the restored optical medium.')
  }
  await fs.unlink(config(profile))
  await forgetImage(profile, state.current)
  await forgetImage(profile, state.pending)
}
module.exports = { chooseMachine, inspect, execute, readCode, readSelectedCode, read, connect, present, restore }
