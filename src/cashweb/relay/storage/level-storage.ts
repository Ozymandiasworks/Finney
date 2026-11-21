/* eslint-disable @typescript-eslint/no-explicit-any */
import { isRelayServerTime, MessageStore } from './storage'
import { MessageIterator } from './message-iterator'
import { closeDatabases } from './close-databases'
import { MessageWrapper } from 'src/cashweb/types/messages'
import level, { LevelDB, LevelDBBatchOperation } from 'level'
import { join } from 'path'

const metadataKeys = {
  schemaVersion: 'schemaVersion',
  lastServerTime: 'lastServerTime',
}

const currentSchemaVersion = 1

// JSON.parse can round a fractional value to an integer or underflow to zero.
function isExactJsonInteger(value: string): boolean {
  const [coefficient, exponent = '0'] = String(value)
    .trim()
    .toLowerCase()
    .split('e')
  const [whole, fraction = ''] = coefficient.split('.')
  const decimalPlaces = fraction.length - Number(exponent)
  return (
    decimalPlaces <= 0 ||
    !/[1-9]/.test((whole + fraction).slice(-decimalPlaces))
  )
}

export class LevelMessageStore implements MessageStore {
  private messageDbLocation: string
  private metadataDbLocation: string
  private schemaVersion?: number
  private openedDb?: LevelDB
  private openedMetadataDb?: LevelDB
  private pendingWrites: Promise<void> = Promise.resolve()
  private closing = false
  private closePromise?: Promise<void>

  constructor(location: string) {
    this.messageDbLocation = join(location, 'messages')
    this.metadataDbLocation = join(location, 'metadata')
  }

  async Open() {
    if (this.closing) {
      throw new Error('Relay message store is closing or closed')
    }
    if (this.openedDb || this.openedMetadataDb) {
      throw new Error('Relay databases already opened')
    }
    try {
      this.openedDb = level(this.messageDbLocation)
      this.openedMetadataDb = level(this.metadataDbLocation)

      const dbSchemaVersion = await this.getSchemaVersion()
      if (!dbSchemaVersion) {
        await this.setSchemaVersion(currentSchemaVersion)
      } else if (dbSchemaVersion < currentSchemaVersion) {
        console.warn('Outdated DB, may need migration')
      } else if (dbSchemaVersion > currentSchemaVersion) {
        console.warn('Newer DB found. Client downgraded?')
      }
    } catch (error) {
      try {
        await this.Close()
      } catch (cleanupError) {
        const failure: Error & { cause?: unknown; cleanupError?: unknown } =
          new Error('Unable to open relay databases')
        failure.cause = error
        failure.cleanupError = cleanupError
        throw failure
      }
      throw error
    }
  }

  async Close() {
    if (!this.closePromise) {
      this.closing = true
      this.closePromise = this.pendingWrites.then(() =>
        closeDatabases(this.openedDb, this.openedMetadataDb),
      )
    }
    await this.closePromise
  }

  private queueWrite<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(new Error('Relay message store is closing or closed'))
    }
    const pending = this.pendingWrites.then(operation)
    this.pendingWrites = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  get db() {
    if (!this.openedDb) {
      throw new Error('No db opened')
    }
    return this.openedDb
  }

  get metadataDb() {
    if (!this.openedMetadataDb) {
      throw new Error('No db opened')
    }
    return this.openedMetadataDb
  }

  async getMessage(payloadDigest: string): Promise<MessageWrapper | undefined> {
    let value: string
    try {
      value = await this.db.get(payloadDigest)
    } catch (err: any) {
      if (err?.type === 'NotFoundError') {
        return
      }
      throw err
    }

    let message
    try {
      message = JSON.parse(value)
    } catch {
      // Decoder errors may include the stored value.
      throw new Error('Invalid stored message')
    }
    if (
      message === null ||
      typeof message !== 'object' ||
      Array.isArray(message) ||
      (Object.prototype.hasOwnProperty.call(message, 'index') &&
        (typeof message.index !== 'string' || message.index !== payloadDigest))
    ) {
      throw new Error('Invalid stored message')
    }
    return message
  }

  async deleteMessage(payloadDigest: string): Promise<void> {
    return this.queueWrite(() => this.db.del(payloadDigest))
  }

  async saveMessage(messageWrapper: MessageWrapper): Promise<void> {
    const index = messageWrapper.index
    const serverTime = messageWrapper.message.serverTime
    const outbound = messageWrapper.outbound || messageWrapper.message.outbound
    if (!outbound && !isRelayServerTime(serverTime)) {
      throw new Error('Invalid relay message server time')
    }
    const value = JSON.stringify(messageWrapper)
    return this.queueWrite(async () => {
      const operations: LevelDBBatchOperation[] = [
        { type: 'put', key: index, value },
      ]
      if (!outbound) {
        const lastServerTime = await this.readLastServerTime()
        if (serverTime > lastServerTime) {
          operations.push({
            type: 'put',
            key: metadataKeys.lastServerTime,
            value: JSON.stringify(serverTime),
          })
        }
      }
      await this.db.batch(operations)
    })
  }

  async mostRecentMessageTime(newLastServerTime?: number): Promise<number> {
    if (newLastServerTime !== undefined && !isRelayServerTime(newLastServerTime)) {
      throw new Error('Invalid relay cursor time')
    }
    return this.queueWrite(async () => {
      const lastServerTime = await this.readLastServerTime()
      if (newLastServerTime !== undefined && newLastServerTime > lastServerTime) {
        await this.db.put(
          metadataKeys.lastServerTime,
          JSON.stringify(newLastServerTime),
        )
        return newLastServerTime
      }
      return lastServerTime
    })
  }

  private async readLastServerTime(): Promise<number> {
    let value: string
    try {
      value = await this.db.get(metadataKeys.lastServerTime)
    } catch (err: any) {
      if (err?.type === 'NotFoundError') {
        return 0
      }
      throw err
    }

    try {
      const cursor: unknown = JSON.parse(value)
      if (isRelayServerTime(cursor) && isExactJsonInteger(value)) {
        return cursor
      }
    } catch {
      // Decoder errors may include the stored value.
    }
    throw new Error('Invalid stored relay cursor')
  }

  private async getSchemaVersion(): Promise<number> {
    if (this.schemaVersion) {
      return this.schemaVersion
    }

    try {
      const value: string = await this.metadataDb.get(
        metadataKeys.schemaVersion,
      )
      return JSON.parse(value)
    } catch (err: any) {
      if (err.type === 'NotFoundError') {
        return 0
      }
      throw err
    }
  }

  private async setSchemaVersion(schemaVersion: number): Promise<void> {
    await this.metadataDb.put(
      metadataKeys.schemaVersion,
      JSON.stringify(schemaVersion),
    )
    // Update cache
    this.schemaVersion = schemaVersion
  }

  async getIterator(): Promise<AsyncIterableIterator<MessageWrapper>> {
    return new MessageIterator(this.db, metadataKeys.lastServerTime)
  }

  /**
   * This will delete everything in the store! Don't call it by accident!
   */
  async clear() {
    return this.queueWrite(async () => {
      await this.db.clear()
      await this.metadataDb.clear()
      this.schemaVersion = undefined
    })
  }
}
