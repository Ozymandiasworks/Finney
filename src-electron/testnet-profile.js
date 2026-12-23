const fs = require('fs')
const path = require('path')

const checkValue = 'Finney testnet desktop storage check v1'
const restartSwitch = 'finney-testnet-profile-restarted'

function readCheck(file, safeStorage) {
  let info
  try {
    info = fs.lstatSync(file)
  } catch (error) {
    if (error.code === 'ENOENT') return undefined
    throw error
  }
  if (!info.isFile() || info.size > 4096) throw Error('Invalid storage check file.')
  const bytes = fs.readFileSync(file)
  try { return safeStorage.decryptString(bytes) === checkValue } catch { return false }
}

// On this Windows runtime, a brand-new Electron profile may lose access to its
// first protected records if the first process is interrupted. Finish one clean
// startup and verify a public check value in the next process, before opening
// the wallet UI. This file is independent of all wallet and journal records.
function prepareTestnetProfile(app, safeStorage) {
  const directory = app.getPath('userData')
  const marker = path.join(directory, 'testnet-storage-check-v1')
  const pending = marker + '.pending'
  if (!safeStorage.isEncryptionAvailable()) throw Error('Protected wallet storage is unavailable.')
  const ready = readCheck(marker, safeStorage)
  if (ready === false) throw Error('Previously verified storage is unavailable under this Windows profile.')
  if (ready) return true
  if (readCheck(pending, safeStorage)) {
    fs.renameSync(pending, marker)
    return true
  }
  if (app.commandLine.hasSwitch(restartSwitch)) throw Error('The reopened profile could not verify protected wallet storage.')

  fs.mkdirSync(directory, { recursive: true })
  const temporary = marker + '.' + process.pid + '.new'
  const file = fs.openSync(temporary, 'wx')
  try {
    try {
      fs.writeFileSync(file, safeStorage.encryptString(checkValue))
      fs.fsyncSync(file)
    } finally {
      fs.closeSync(file)
    }
    fs.renameSync(temporary, pending)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
  app.relaunch({ args: [...process.argv.slice(1), '--' + restartSwitch] })
  app.quit()
  return false
}

module.exports = { prepareTestnetProfile }
