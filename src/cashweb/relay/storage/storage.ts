import { MessageWrapper } from '../../types/messages'
export const scopedRelayCursorPrefix = 'receiptCursor:'

export function isRelayServerTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export class MessageResult implements IteratorYieldResult<MessageWrapper> {
  done: false
  value: MessageWrapper

  constructor(value: MessageWrapper) {
    this.done = false
    this.value = value
  }
}

export class MessageReturnResult
  implements IteratorReturnResult<MessageWrapper | undefined>
{
  done: true
  value: MessageWrapper | undefined

  constructor(value: MessageWrapper | undefined = undefined) {
    this.done = true
    this.value = value
  }
}

export interface MessageStore {
  getMessage(payloadDigest: string): Promise<MessageWrapper | undefined>
  saveMessage(
    message: MessageWrapper,
    options?: { advanceCursor?: boolean; sync?: boolean },
  ): Promise<void>
  deleteMessage(payloadDigest: string): Promise<void>
  mostRecentMessageTime(newLastServerTime?: number): Promise<number>
  // Stores sharing one database across mailboxes can keep separate cursors.
  scopedMessageTime?(
    scope: string,
    isCurrent: () => boolean,
    newLastServerTime?: number,
  ): Promise<number>
  getIterator(): Promise<AsyncIterableIterator<MessageWrapper>>
  // Stores with access to persisted keys should provide a key-bound reader.
  getKeyBoundIterator?(): Promise<AsyncIterableIterator<MessageWrapper>>
  clear(): Promise<void>
}
