import { Address, crypto } from 'bitcore-lib-xec'
import { colorSalt, xecUnit } from './constants'

export function formatBalance(balance: number) {
  const isNegative = balance < 0 ? '-' : ''
  const sats = Math.abs(balance)
  if (sats < 100) {
    return isNegative + String(sats) + ' sats'
  }

  return isNegative + (sats / 100).toFixed(2) + ' ' + xecUnit
}

export function addressColor(address: Address) {
  const rawAddress = address.toBuffer()

  // Add salt
  const saltedAddress = Buffer.concat([rawAddress, colorSalt])

  const hashbuf = crypto.Hash.sha256(saltedAddress)
  const hue = hashbuf[0]
  const saturation = hashbuf[1] / 255

  return { hue, saturation }
}

export function addressColorFromStr(addrStr: string) {
  const addrObj = new Address(addrStr)
  const { hue, saturation } = addressColor(addrObj)
  const color = `hsl(${hue}, ${saturation * 100}%, 60%)`
  return color
}
