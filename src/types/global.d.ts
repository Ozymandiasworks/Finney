import type { PaidSendRecordsBridge } from 'src/cashweb/relay/paid-send'

export interface Badge {
  updateBadge: (increment: number) => void
  setBadgeCount: (badgeCount: number) => void
}

export interface External {
  open: (url: string) => void
}

declare global {
  interface Window {
    badge: Badge
    url: External
    paidSendRecords?: PaidSendRecordsBridge
    offlineReceiptOwner?: string
    finneyReplyReview?: {
      manageDrive(peer: string): Promise<'connected' | 'restored' | null>
      owner: string
      read: (peer: string) => Promise<{
        txid: string
        state: 'cancelled' | 'submitted' | 'confirmed' | 'submission-unknown'
      } | null>
    }
    finneyContactScan?: {
      read(owner: string): Promise<{ id: string; text: string } | null>
      pair(
        id: string,
        owner: string,
        peer: string,
      ): Promise<'paired' | 'delivered' | null>
    }
    pairOfflineInbox?: (
      file: File,
      owner: string,
      peer: string,
      sha256: string,
      role?: 'offline' | 'host',
    ) => Promise<boolean>
  }
}
