const { contextBridge, ipcRenderer } = require('electron')

let calls = 0
let pending = false
const failure = code => ({ ok: false, code })
const codes = new Set(['CLOSED', 'DENIED', 'LIMIT', 'BUSY', 'INVALID_REQUEST', 'PREPARATION_FAILED'])

function validText(text) {
  if (typeof text !== 'string' || text.length < 1 || text.length > 1024) return false
  let bytes = 0
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index)
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(++index)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      bytes += 4
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false
    else bytes += unit < 0x80 ? 1 : unit < 0x800 ? 2 : 3
    if (bytes > 1024) return false
  }
  return true
}

contextBridge.exposeInMainWorld('localPreparation', Object.freeze({
  async prepare(text) {
    if (calls >= 20) return failure('LIMIT')
    calls++
    if (pending) return failure('BUSY')
    if (!validText(text)) return failure('INVALID_REQUEST')
    pending = true
    try {
      const result = await ipcRenderer.invoke('finney:local-preparation:prepare', { version: 1, text })
      if (result && result.ok === true && result.verified === true &&
          typeof result.artifactId === 'string' && /^[0-9a-f]{64}$/.test(result.artifactId) &&
          Number.isInteger(result.ciphertextBytes) && result.ciphertextBytes > 0 &&
          result.ciphertextBytes <= 1048576) {
        return { ok: true, artifactId: result.artifactId, ciphertextBytes: result.ciphertextBytes, verified: true }
      }
      return failure(result && result.ok === false && codes.has(result.code)
        ? result.code : 'PREPARATION_FAILED')
    } catch { return failure('PREPARATION_FAILED') }
    finally { pending = false }
  },
}))
