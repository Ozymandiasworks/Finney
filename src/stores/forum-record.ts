import type { ForumMessage } from 'src/cashweb/types/forum'

type PersistedForumMessage = Omit<ForumMessage, 'timestamp' | 'replies'> & {
  timestamp: string
  replies: PersistedForumMessage[]
}

// JSON from the settings row has strings in place of Date instances.
// Retain only the shape that the forum store's current save path emits.
export function isPersistedForumMessage(
  value: unknown,
): value is PersistedForumMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const message = value as Record<string, unknown>
  return (
    typeof message.poster === 'string' &&
    typeof message.topic === 'string' &&
    typeof message.payloadDigest === 'string' &&
    message.payloadDigest.length > 0 &&
    typeof message.satoshis === 'number' &&
    Number.isFinite(message.satoshis) &&
    typeof message.timestamp === 'string' &&
    Array.isArray(message.entries) &&
    message.entries.every(entry => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry))
        return false
      const post = entry as Record<string, unknown>
      return (
        post.kind === 'post' &&
        (!('title' in post) || typeof post.title === 'string') &&
        (!('url' in post) || typeof post.url === 'string') &&
        (!('message' in post) || typeof post.message === 'string')
      )
    }) &&
    (!('parentDigest' in message) ||
      typeof message.parentDigest === 'string') &&
    Array.isArray(message.replies) &&
    message.replies.every(isPersistedForumMessage)
  )
}
