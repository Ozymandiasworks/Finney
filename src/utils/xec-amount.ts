import { maxXecSatoshis, SATS_PER_XEC } from './constants'

export function parseXecAmount(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  const text = String(value).trim()
  if (!/^(?:[0-9]+(?:\.[0-9]{0,2})?|\.[0-9]{1,2})$/.test(text)) return null
  const [whole, cents = ''] = text.split('.')
  const satoshis = Number(whole) * SATS_PER_XEC + Number(cents.padEnd(2, '0'))
  return Number.isSafeInteger(satoshis) && satoshis <= maxXecSatoshis
    ? satoshis
    : null
}
