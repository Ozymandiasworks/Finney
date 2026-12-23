/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  isRelayServerTime,
  MessageStore,
  scopedRelayCursorPrefix,
} from './storage'
import { MessageIterator } from './message-iterator'
import { closeDatabases } from './close-databases'
import { MessageWrapper } from 'src/cashweb/types/messages'
import level, { LevelDB, LevelDBBatchOperation } from 'level'
import { join } from 'path'

function openProviderDatabase(location: string): Promise<LevelDB> {
  // The locked factory supports a callback beyond the local one-argument declaration.
  const open = level as (
    path: string,
    callback: (error: Error | null, database: LevelDB) => void,
  ) => LevelDB
  return new Promise<LevelDB>((resolve, reject) => {
    open(location, (error, database) => {
      if (error) {
        reject(error)
      } else {
        resolve(database)
      }
    })
  })
}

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
  private opening?: Promise<void>
  private closing = false
  private closePromise?: Promise<void>

  constructor(location: string) {
    this.messageDbLocation = join(location, 'messages')
    this.metadataDbLocation = join(location, 'metadata')
  }

  async Open() {
    this.assertNotClosing()
    if (this.opening || this.openedDb || this.openedMetadataDb) {
      throw new Error('Relay databases already opened')
    }
    // Register initialization before entering either provider.
    const opening = Promise.resolve().then(() => this.initializeDatabases())
    this.opening = opening
    try {
      await opening
      this.assertNotClosing()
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
    } finally {
      this.opening = undefined
    }
  }

  private assertNotClosing(): void {
    if (this.closing) {
      throw new Error('Relay message store is closing or closed')
    }
  }

  private async initializeDatabases(): Promise<void> {
    this.assertNotClosing()
    this.openedDb = await openProviderDatabase(this.messageDbLocation)
    this.assertNotClosing()
    this.openedMetadataDb = await openProviderDatabase(this.metadataDbLocation)
    this.assertNotClosing()

    const dbSchemaVersion = await this.getSchemaVersion()
    this.assertNotClosing()
    if (dbSchemaVersion === 0) {
      await this.setSchemaVersion(currentSchemaVersion)
    } else if (dbSchemaVersion < currentSchemaVersion) {
      console.warn('Outdated DB, may need migration')
    } else if (dbSchemaVersion > currentSchemaVersion) {
      console.warn('Newer DB found. Client downgraded?')
    }
    this.assertNotClosing()
  }

  async Close() {
    if (!this.closePromise) {
      this.closing = true
      if (this.opening) {
        // Drain initialization, excluding the public Open's cleanup wait.
        const initialized = this.opening.then(
          () => undefined,
          () => undefined,
        )
        this.pendingWrites = this.pendingWrites.then(() => initialized)
      }
      this.closePromise = this.pendingWrites.then(() =>
        closeDatabases(this.openedDb, this.openedMetadataDb),
      )
    }
    await this.closePromise
  }

  private queueWrite<T>(operation: () => Promise<T>): Promise<T> {
    if (this.closing) {
      return Promise.reject(
        new Error('Relay message store is closing or closed'),
      )
    }
    const pending = this.pendingWrites.then(() => {
      const opening = this.opening
      return opening ? opening.then(operation) : operation()
    })
    this.pendingWrites = pending.then(
      () => undefined,
      () => undefined,
    )
    return pending
  }

  private assertReadAdmission(): void {
    this.assertNotClosing()
    if (this.opening || !this.openedDb || !this.openedMetadataDb) {
      throw new Error('No db opened')
    }
  }

  get db() {
    this.assertReadAdmission()
    return this.ownedDb
  }

  get metadataDb() {
    this.assertReadAdmission()
    return this.ownedMetadataDb
  }

  // Initialization and admitted writes keep internal handle access while draining.
  private get ownedDb(): LevelDB {
    if (!this.openedDb) {
      throw new Error('No db opened')
    }
    return this.openedDb
  }

  private get ownedMetadataDb(): LevelDB {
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
    return this.queueWrite(() => this.ownedDb.del(payloadDigest))
  }

  async saveMessage(
    messageWrapper: MessageWrapper,
    {
      advanceCursor = true,
      sync = false,
    }: { advanceCursor?: boolean; sync?: boolean } = {},
  ): Promise<void> {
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
      if (!outbound && advanceCursor) {
        const lastServerTime = await this.readLastServerTime()
        if (serverTime > lastServerTime) {
          operations.push({
            type: 'put',
            key: metadataKeys.lastServerTime,
            value: JSON.stringify(serverTime),
          })
        }
      }
      if (sync) await this.ownedDb.batch(operations, { sync: true })
      else await this.ownedDb.batch(operations)
    })
  }

  async mostRecentMessageTime(newLastServerTime?: number): Promise<number> {
    if (
      newLastServerTime !== undefined &&
      !isRelayServerTime(newLastServerTime)
    ) {
      throw new Error('Invalid relay cursor time')
    }
    return this.queueWrite(async () => {
      const lastServerTime = await this.readLastServerTime()
      if (
        newLastServerTime !== undefined &&
        newLastServerTime > lastServerTime
      ) {
        await this.ownedDb.put(
          metadataKeys.lastServerTime,
          JSON.stringify(newLastServerTime),
        )
        return newLastServerTime
      }
      return lastServerTime
    })
  }

  async scopedMessageTime(
    scope: string,
    isCurrent: () => boolean,
    newLastServerTime?: number,
  ): Promise<number> {
    if (!/^[0-9a-f]{64}$/.test(scope)) {
      throw new Error('Invalid relay cursor scope')
    }
    if (
      newLastServerTime !== undefined &&
      !isRelayServerTime(newLastServerTime)
    ) {
      throw new Error('Invalid relay cursor time')
    }
    const key = scopedRelayCursorPrefix + scope
    return this.queueWrite(async () => {
      if (!isCurrent()) throw new Error('Relay cursor context changed')
      const stored = await this.readLastServerTime(key)
      if (!isCurrent()) throw new Error('Relay cursor context changed')
      if (newLastServerTime !== undefined && newLastServerTime > stored) {
        await this.ownedDb.put(key, JSON.stringify(newLastServerTime))
        return newLastServerTime
      }
      return stored
    })
  }

  private async readLastServerTime(
    key = metadataKeys.lastServerTime,
  ): Promise<number> {
    let value: string
    try {
      value = await this.ownedDb.get(key)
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

    let value: string
    try {
      value = await this.ownedMetadataDb.get(metadataKeys.schemaVersion)
    } catch (err: any) {
      if (err?.type === 'NotFoundError') {
        return 0
      }
      throw err
    }

    let version: unknown
    try {
      version = JSON.parse(value)
    } catch {
      // Decoder errors may include the stored value.
      throw new SyntaxError('Invalid stored relay schema version')
    }
    if (
      typeof version !== 'number' ||
      !Number.isSafeInteger(version) ||
      version < 0 ||
      !isExactJsonInteger(value)
    ) {
      throw new Error('Invalid stored relay schema version')
    }
    return version
  }

  private async setSchemaVersion(schemaVersion: number): Promise<void> {
    await this.ownedMetadataDb.put(
      metadataKeys.schemaVersion,
      JSON.stringify(schemaVersion),
    )
    // Update cache
    this.schemaVersion = schemaVersion
  }

  async getIterator(): Promise<AsyncIterableIterator<MessageWrapper>> {
    return new MessageIterator(this.db, metadataKeys.lastServerTime, () =>
      this.assertNotClosing(),
    )
  }

  async getKeyBoundIterator(): Promise<AsyncIterableIterator<MessageWrapper>> {
    return new MessageIterator(
      this.db,
      metadataKeys.lastServerTime,
      () => this.assertNotClosing(),
      true,
    )
  }

  /**
   * This will delete everything in the store! Don't call it by accident!
   */
  async clear() {
    return this.queueWrite(async () => {
      // Messages and all their retrieval cursors are cleared by one provider.
      await this.ownedDb.clear()
      await this.ownedMetadataDb.clear()
      this.schemaVersion = undefined
    })
  }
}
