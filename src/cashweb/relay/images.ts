import type { Entry } from '../registry/metadata_pb'
import { maxRelayMessageBytes } from '../../utils/constants'

export const maxChatImageBytes = maxRelayMessageBytes
export const maxProfileAvatarBytes = 2 * 1024 * 1024

export function isImageContentType(value: unknown): value is string {
  return typeof value === 'string' && /^image\/[a-z0-9.+-]+$/i.test(value)
}

export function arrayBufferToBase64(buffer: Uint8Array) {
  return Buffer.from(
    buffer.buffer,
    buffer.byteOffset,
    buffer.byteLength,
  ).toString('base64')
}

export function entryToImage(entry: Entry, maxBytes = maxChatImageBytes) {
  const bytes = entry.getBody()
  const contentType = entry.getHeadersList()[0]?.getValue()
  if (
    !isImageContentType(contentType) ||
    typeof bytes === 'string' ||
    bytes.byteLength === 0 ||
    bytes.byteLength > maxBytes
  ) {
    return null
  }
  return (
    'data:' +
    contentType.toLowerCase() +
    ';base64,' +
    arrayBufferToBase64(bytes)
  )
}
