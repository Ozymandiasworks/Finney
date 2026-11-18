/* eslint-disable @typescript-eslint/no-explicit-any */
import level, { LevelDB } from 'level'
import { join } from 'path'

import { UtxoStore } from './storage'
import { OutpointIterator } from './outpoint-iterator'
import { calcUtxoId } from '../helpers'
import { Utxo, UtxoId } from 'src/cashweb/types/utxo'

const metadataKeys = {
  schemaVersion: 'schemaVersion',
  lastServerTime: 'lastServerTime',
}

const currentSchemaVersion = 1

type CausedFailure = Error & { cause: unknown }
type OperationFailure = CausedFailure & { operation: string }

export class LevelUtxoStore implements UtxoStore {
  private utxoDbLocation: string
  private metadataDbLocation: string
  private schemaVersion?: number
  private openedDb?: LevelDB
  private openedMetadataDb?: LevelDB
  private cache: Map<UtxoId, Utxo>
  private deletedUtxos: Set<UtxoId>
  private opening = false
  private closing = false
  private loading = false
  private pending: Promise<void> = Promise.resolve()
  private closeAttempt?: Promise<void>
  private operationFailure?: OperationFailure
  private outpointsCloseFailure?: CausedFailure
  private metadataCloseFailure?: CausedFailure

  constructor(location: string) {
    this.utxoDbLocation = join(location, 'outpoints')
    this.metadataDbLocation = join(location, 'metadata')
    this.cache = new Map<UtxoId, Utxo>()
    this.deletedUtxos = new Set<UtxoId>()
  }

  get db() {
    if (!this.openedDb) {
      throw new Error('No db opened')
    }
    return this.openedDb
  }

  async Open() {
    if (
      this.opening ||
      this.closing ||
      this.closeAttempt ||
      this.openedDb ||
      this.openedMetadataDb
    ) {
      throw new Error('Wallet databases already opened or unavailable')
    }
    this.opening = true
    try {
      this.openedDb = level(this.utxoDbLocation)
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
      this.opening = false
      try {
        await this.Close()
      } catch (cleanupError) {
        const failure: Error & { cause?: unknown; cleanupError?: unknown } =
          new Error('Unable to open wallet databases')
        failure.cause = error
        failure.cleanupError = cleanupError
        throw failure
      }
      throw error
    } finally {
      this.opening = false
    }
  }

  // Observe this promise without introducing an unhandled async wrapper.
  // Accepted-operation and cleanup failures are retained separately.
  private observe<T>(promise: Promise<T>): Promise<T> {
    void promise.catch(() => undefined)
    return promise
  }

  private hasFailure(): boolean {
    return Boolean(
      this.operationFailure ||
        this.outpointsCloseFailure ||
        this.metadataCloseFailure,
    )
  }

  private completionError(message: string): Error {
    const failure: Error & {
      operationError?: OperationFailure
      outpointsCloseError?: CausedFailure
      metadataCloseError?: CausedFailure
      outpointsClosed?: boolean
      metadataClosed?: boolean
    } = new Error(message)
    failure.operationError = this.operationFailure
    failure.outpointsCloseError = this.outpointsCloseFailure
    failure.metadataCloseError = this.metadataCloseFailure
    failure.outpointsClosed = this.openedDb === undefined
    failure.metadataClosed = this.openedMetadataDb === undefined
    return failure
  }

  private assertMutationAdmission(): void {
    if (this.opening || this.closing) {
      throw new Error('Wallet databases are opening or closing')
    }
    if (this.loading) {
      throw new Error('Wallet data load is pending')
    }
    if (!this.openedDb || !this.openedMetadataDb) {
      throw new Error('Wallet databases are not opened')
    }
    if (this.hasFailure()) {
      throw this.completionError('Wallet database work previously failed')
    }
  }

  private enqueue(
    operationName: string,
    work: () => Promise<void>,
  ): Promise<void> {
    const operation = this.pending.then(work).catch((cause: unknown) => {
      const failure = new Error(
        'Wallet database ' + operationName + ' failed',
      ) as OperationFailure
      failure.operation = operationName
      failure.cause = cause
      if (this.operationFailure === undefined) {
        this.operationFailure = failure
      }
      throw failure
    })
    // A failed operation must not skip work already accepted after it.
    // Both handlers settle normally; every operation has a rejection observer.
    this.pending = operation.then(
      () => undefined,
      () => undefined,
    )
    return operation
  }

  // Class-local barrier for work accepted before this call. Not a UtxoStore API.
  flush(): Promise<void> {
    if (this.opening) {
      return this.observe(
        Promise.reject(new Error('Wallet databases are opening')),
      )
    }
    const barrier = this.pending
    return this.observe(
      barrier.then(() => {
        if (this.hasFailure()) {
          throw this.completionError('Wallet database work failed')
        }
      }),
    )
  }

  Close(): Promise<void> {
    if (this.opening) {
      return this.observe(
        Promise.reject(new Error('Await Open before closing wallet databases')),
      )
    }
    if (this.closeAttempt) {
      return this.closeAttempt
    }
    this.closing = true
    const attempt = this.finishClose()
    this.closeAttempt = attempt
    void attempt.then(
      () => {
        this.closeAttempt = undefined
      },
      () => {
        this.closeAttempt = undefined
      },
    )
    return attempt
  }

  private async closeOwnedDatabase(
    name: 'outpoints' | 'metadata',
    database: LevelDB | undefined,
  ): Promise<void> {
    if (database === undefined) {
      return
    }
    try {
      await database.close()
      if (name === 'outpoints') {
        this.openedDb = undefined
      } else {
        this.openedMetadataDb = undefined
        this.schemaVersion = undefined
      }
    } catch (cause) {
      const failure = new Error(
        'Unable to close wallet ' + name + ' database',
      ) as CausedFailure
      failure.cause = cause
      if (name === 'outpoints') {
        if (this.outpointsCloseFailure === undefined) {
          this.outpointsCloseFailure = failure
        }
      } else if (this.metadataCloseFailure === undefined) {
        this.metadataCloseFailure = failure
      }
    }
  }

  private async finishClose(): Promise<void> {
    await this.pending
    await Promise.all([
      this.closeOwnedDatabase('outpoints', this.openedDb),
      this.closeOwnedDatabase('metadata', this.openedMetadataDb),
    ])
    if (this.hasFailure()) {
      // Keep admission shut even when all handles closed successfully.
      // A retry may release retained handles; it cannot erase the first failure.
      throw this.completionError('Unable to complete wallet database shutdown')
    }
    this.pending = Promise.resolve()
    this.closing = false
  }

  private getMetadataDatabase() {
    if (!this.openedMetadataDb) {
      throw new Error('No metadata db opened')
    }
    return this.openedMetadataDb
  }

  getById(id: UtxoId): Utxo | undefined {
    return this.cache.get(id)
  }

  deleteById(id: UtxoId): void {
    this.assertMutationAdmission()
    const db = this.db
    this.cache.delete(id)
    this.deletedUtxos.add(id)
    void this.enqueue('delete', () => db.del(id))
  }

  put(outpoint: Utxo): void {
    this.assertMutationAdmission()
    const index = calcUtxoId(outpoint)
    if (this.deletedUtxos.has(index)) {
      return
    }
    const value = JSON.stringify(outpoint)
    if (typeof value !== 'string') {
      throw new Error('Unable to serialize wallet outpoint')
    }
    // Serialization may invoke object code. Recheck before accepting work.
    this.assertMutationAdmission()
    if (this.deletedUtxos.has(index)) {
      return
    }
    const db = this.db
    this.cache.set(index, outpoint)
    void this.enqueue('put', () => db.put(index, value))
  }

  freezeById(utxoId: UtxoId): void {
    this.assertMutationAdmission()
    if (this.deletedUtxos.has(utxoId)) {
      return
    }
    const utxo = this.getById(utxoId)
    if (utxo === undefined) {
      console.error(`trying to freeze non-existant utxo ${utxoId}`)
      return
    }
    utxo.frozen = true
    this.put(utxo)
  }

  unfreezeById(utxoId: UtxoId): void {
    this.assertMutationAdmission()
    const utxo = this.getById(utxoId)
    if (utxo === undefined) {
      console.error(`trying to unfreeze non-existant utxo ${utxoId}`)
      return
    }
    utxo.frozen = false
    this.put(utxo)
  }

  private async getSchemaVersion(): Promise<number> {
    if (this.schemaVersion) {
      return this.schemaVersion
    }

    const db = this.getMetadataDatabase()
    try {
      const valueString: string = await db.get(metadataKeys.schemaVersion)
      return JSON.parse(valueString)
    } catch (err: any) {
      if (err !== null && typeof err === 'object' && err.type === 'NotFoundError') {
        return 0
      }
      throw err
    }
  }

  private async setSchemaVersion(schemaVersion: number) {
    const db = this.getMetadataDatabase()
    await db.put(metadataKeys.schemaVersion, JSON.stringify(schemaVersion))
    // Update cache
    this.schemaVersion = schemaVersion
  }

  getUtxoMap(): Map<string, Utxo> {
    return this.cache
  }

  async utxosIter(): Promise<AsyncIterableIterator<Utxo>> {
    return new OutpointIterator(this.db, false)
  }

  async frozenUtxosIter(): Promise<AsyncIterableIterator<Utxo>> {
    return new OutpointIterator(this.db, true)
  }

  loadData(): Promise<void> {
    try {
      this.assertMutationAdmission()
      const db = this.db
      this.loading = true
      const operation = this.enqueue('loadData', async () => {
        if (this.operationFailure !== undefined) {
          throw this.operationFailure
        }
        const staged = new Map<UtxoId, Utxo>()
        const outpointIterator = new OutpointIterator(db, false)
        for await (const outpoint of outpointIterator) {
          staged.set(calcUtxoId(outpoint), outpoint)
        }
        // No newly admitted mutations can race this publication.
        for (const [id, outpoint] of staged) {
          this.cache.set(id, outpoint)
        }
      })
      return this.observe(
        operation.then(
          () => {
            this.loading = false
          },
          error => {
            this.loading = false
            throw error
          },
        ),
      )
    } catch (error) {
      return this.observe(Promise.reject(error))
    }
  }

  /**
   * This will delete everything in the store! Don't call it by accident!
   */
  clear(): Promise<void> {
    try {
      this.assertMutationAdmission()
      const db = this.db
      const metadataDb = this.getMetadataDatabase()
      this.cache = new Map<UtxoId, Utxo>()
      this.deletedUtxos = new Set<UtxoId>()
      return this.enqueue('clear', async () => {
        await db.clear()
        await metadataDb.clear()
        this.schemaVersion = undefined
      })
    } catch (error) {
      return this.observe(Promise.reject(error))
    }
  }
}
