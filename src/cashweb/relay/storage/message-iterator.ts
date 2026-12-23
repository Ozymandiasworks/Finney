import type { MessageWrapper } from '../../types/messages'

export const scopedRelayCursorPrefix = 'receiptCursor:'

interface MessageCursor {
  next(callback: (error?: unknown, key?: string, value?: string) => void): void
  end(callback: (error?: unknown) => void): void
}

interface MessageDatabase {
  iterator(options: object): MessageCursor
}

export class MessageIterator implements AsyncIterableIterator<MessageWrapper> {
  private db: MessageDatabase
  private lastServerTimeKey: string
  private cursor?: MessageCursor
  private busy = false
  private closed = false
  private endRequested = false
  private failure?: Error & { cleanupError?: Error }
  private readonly assertReadAdmission?: () => void
  private readonly requireKeyBinding: boolean

  constructor(
    db: MessageDatabase,
    lastServerTimeKey: string,
    assertReadAdmission?: () => void,
    requireKeyBinding = false,
  ) {
    this.db = db
    this.lastServerTimeKey = lastServerTimeKey
    this.assertReadAdmission = assertReadAdmission
    this.requireKeyBinding = requireKeyBinding
  }

  private read(): Promise<{ key?: string; value?: string }> {
    return new Promise((resolve, reject) => {
      this.assertReadAdmission?.()
      const cursor = this.cursor
      if (!cursor) {
        reject(new Error('Message iterator is unavailable'))
        return
      }
      cursor.next((error, key, value) => {
        if (error) {
          reject(new Error('Unable to read message iterator'))
          return
        }
        resolve({ key, value })
      })
    })
  }

  private async finish(): Promise<void> {
    if (this.closed) {
      return
    }
    const cursor = this.cursor
    if (!cursor) {
      this.closed = true
      return
    }
    if (this.endRequested) {
      throw this.failure || new Error('Message iterator end not confirmed')
    }
    this.endRequested = true
    try {
      await new Promise<void>((resolve, reject) => {
        cursor.end(error => {
          if (error) {
            reject(new Error('Unable to end message iterator'))
            return
          }
          resolve()
        })
      })
    } catch {
      this.failure = new Error('Unable to end message iterator')
      throw this.failure
    }
    this.closed = true
  }

  private async fail(message: string): Promise<never> {
    const failure: Error & { cleanupError?: Error } = new Error(message)
    try {
      await this.finish()
    } catch {
      failure.cleanupError = new Error('Unable to end message iterator')
    }
    this.failure = failure
    throw failure
  }

  async next(): Promise<IteratorResult<MessageWrapper>> {
    if (this.busy) {
      throw new Error('Message iterator operation already pending')
    }
    this.busy = true
    try {
      if (this.failure) {
        throw this.failure
      }
      if (this.closed) {
        return { done: true, value: undefined }
      }
      if (!this.cursor) {
        try {
          this.assertReadAdmission?.()
          this.cursor = this.db.iterator({})
        } catch {
          this.failure = new Error('Unable to open message iterator')
          throw this.failure
        }
      }
      while (true) {
        let record: { key?: string; value?: string }
        try {
          record = await this.read()
        } catch {
          return await this.fail('Unable to read message iterator')
        }
        if (record.key === undefined && record.value === undefined) {
          await this.finish()
          return { done: true, value: undefined }
        }
        if (
          record.key === this.lastServerTimeKey ||
          (typeof record.key === 'string' &&
            record.key.startsWith(scopedRelayCursorPrefix))
        ) {
          continue
        }
        let message: MessageWrapper
        try {
          message = JSON.parse(record.value as string)
          if (
            message === null ||
            typeof message !== 'object' ||
            Array.isArray(message)
          ) {
            throw new Error('Invalid stored message')
          }
        } catch {
          return await this.fail('Invalid stored message')
        }
        if (
          this.requireKeyBinding &&
          (typeof record.key !== 'string' ||
            record.key.length === 0 ||
            !Object.prototype.hasOwnProperty.call(message, 'index') ||
            message.index !== record.key)
        ) {
          continue
        }
        return { done: false, value: message }
      }
    } finally {
      this.busy = false
    }
  }

  async return(): Promise<IteratorResult<MessageWrapper>> {
    if (this.busy) {
      throw new Error('Message iterator operation already pending')
    }
    this.busy = true
    try {
      if (this.failure) {
        throw this.failure
      }
      await this.finish()
      return { done: true, value: undefined }
    } finally {
      this.busy = false
    }
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<MessageWrapper> {
    return this
  }
}
