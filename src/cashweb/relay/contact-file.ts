import assert from 'assert'
import { SignedPayload } from '../signed_payload/payload_pb'

export const maxContactFileSize = 6 * 1024 * 1024

export function readContactFile(text: string) {
  assert(text.length <= maxContactFileSize, 'Contact file is too large')
  const record = JSON.parse(text)
  assert(
    record?.format === 'finney-public-contact-v1' &&
      typeof record.address === 'string',
  )
  assert(/^ectest:[a-z0-9]+$/.test(record.address))
  function payload(value: unknown) {
    assert(typeof value === 'string' && value.length > 0)
    const bytes = Buffer.from(value, 'base64')
    assert(
      bytes.length <= 2 * 1024 * 1024 && bytes.toString('base64') === value,
    )
    return SignedPayload.deserializeBinary(bytes)
  }
  return {
    address: record.address as string,
    registry: payload(record.registry),
    profile: payload(record.profile),
  }
}
