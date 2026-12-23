// Development-only helpers for the localhost relay/keyserver used while the
// Finney protocol port is being validated. These exceptions must never apply
// to remote relays or onion services.
const mailboxPort = process.env.FINNEY_PACKAGED_MAILBOX_PORT
export const LOCAL_DEVELOPMENT_TOKEN = mailboxPort
  ? (window as Window & { finneyInboxAccess?: string }).finneyInboxAccess || ''
  : process.env.FINNEY_LOCAL_RELAY_TOKEN || ''

export function isLocalDevelopmentUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    if (mailboxPort) {
      return (
        url.origin === 'http://127.0.0.1:' + mailboxPort ||
        url.origin === 'http://127.0.0.1:' + (Number(mailboxPort) + 1)
      )
    }
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') &&
      (url.hostname === '127.0.0.1' || url.hostname === 'localhost')
    )
  } catch (_) {
    return false
  }
}
