const fs = require('fs')
const path = require('path')
const { createHash, randomUUID } = require('crypto')

const filename = 'offline-inbox.json'
const maxCardBytes = 6 * 1024 * 1024
const address = /^ectest:[a-z0-9]{42}$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

function environment(profile, pair) {
  const role = pair?.role === undefined ? 'offline' : pair.role
  if (pair?.version !== 1 || !address.test(pair.owner) || !/^[0-9a-f]{64}$/.test(pair.card) ||
      !['offline', 'host'].includes(role) || (role === 'offline' &&
      (typeof pair.folder !== 'string' || !/^[A-Za-z]:\\/.test(pair.folder) || path.normalize(pair.folder) !== pair.folder)))
    throw Error('Invalid saved offline inbox')
  const offline = role === 'offline'
  return {
    FINNEY_PAIRED_WALLET_ADDRESS: pair.owner,
    FINNEY_PAIRED_CONTACT_FILE: path.join(profile, 'paired-contacts', pair.card + '.finney-contact.json'),
    FINNEY_PAIRED_CONFIRMED_INBOX: offline ? pair.folder : path.join(profile, 'confirmed-replies', pair.card),
    FINNEY_PAIRED_FUNDING_FILE: offline ? path.join(pair.folder, pair.owner.slice(7) + '.finney-funding.json') : '',
    FINNEY_PAIRED_OFFLINE_HISTORY: offline ? '1' : '0',
  }
}

function read(profile) {
  const config = path.join(profile, filename)
  try { return environment(profile, JSON.parse(fs.readFileSync(config, 'utf8'))) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
}

async function choose(profile, { owner, peer, file, sha256, role = 'offline' }, confirm) {
  if (!address.test(owner) || !address.test(peer) || owner === peer || !/^[0-9a-f]{64}$/.test(sha256) ||
      typeof file !== 'string' || !/^[A-Za-z]:\\/.test(file) || path.normalize(file) !== file)
    throw Error('Invalid contact selection')
  const stat = await fs.promises.lstat(file)
  if (!stat.isFile() || stat.size > maxCardBytes) throw Error('Invalid contact file')
  const bytes = await fs.promises.readFile(file)
  const card = JSON.parse(bytes.toString('utf8'))
  if (bytes.length > maxCardBytes || digest(bytes) !== sha256 || card.address !== peer ||
      card.format !== 'finney-public-contact-v1') throw Error('The reviewed public contact changed')
  const pair = { version: 1, owner, card: sha256, role, ...(role === 'offline' && { folder: path.dirname(file) }) }
  return savePair(profile, pair, peer, bytes, confirm)
}

async function saveScannedHost(profile, { owner, peer, bytes }, confirm, isCurrent) {
  if (!address.test(owner) || !address.test(peer) || owner === peer) throw Error('Invalid pairing addresses')
  const pair = { version: 1, owner, card: digest(bytes), role: 'host' }
  return savePair(profile, pair, peer, bytes, confirm, isCurrent)
}

async function savePair(profile, pair, peer, bytes, confirm, isCurrent = () => true) {
  const settings = environment(profile, pair)
  if (!await confirm({ owner: pair.owner, peer, role: pair.role, folder: settings.FINNEY_PAIRED_CONFIRMED_INBOX }) || !isCurrent()) return false
  if (pair.role === 'host') await fs.promises.mkdir(settings.FINNEY_PAIRED_CONFIRMED_INBOX, { recursive: true })
  const cardFile = settings.FINNEY_PAIRED_CONTACT_FILE
  await fs.promises.mkdir(path.dirname(cardFile), { recursive: true })
  // A complete contact must be available before switching this profile to it.
  await replace(cardFile, bytes)
  if (!isCurrent()) return false
  await replace(path.join(profile, filename), JSON.stringify(pair) + '\n')
  return true
}

async function replace(file, bytes) {
  const temporary = file + '.' + randomUUID() + '.new'
  try {
    await fs.promises.writeFile(temporary, bytes, { flag: 'wx' })
    await fs.promises.rename(temporary, file)
  } finally { await fs.promises.rm(temporary, { force: true }) }
}

module.exports = { read, choose, saveScannedHost }
