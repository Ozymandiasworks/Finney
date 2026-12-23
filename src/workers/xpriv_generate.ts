import { HDPrivateKey } from 'bitcore-lib-xec'
import { mnemonicToSeedSync, validateMnemonic } from 'bip39'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ctx: Worker = self as any

ctx.addEventListener('message', function (event) {
  try {
    if (typeof event.data !== 'string' || !validateMnemonic(event.data)) {
      ctx.postMessage({ status: 'invalid' })
      return
    }
    const hexSeed = mnemonicToSeedSync(event.data).toString('hex')
    const xPrivKey = HDPrivateKey.fromSeed(hexSeed)
    ctx.postMessage({ status: 'ready', key: xPrivKey.toObject() })
  } catch {
    ctx.postMessage({ status: 'failed' })
  }
})
