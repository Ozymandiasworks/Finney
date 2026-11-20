/* eslint-disable @typescript-eslint/no-explicit-any */
import level, { LevelDB, LevelDBBatchOperation } from 'level'
import { join } from 'path'
import { PrivateKey } from 'bitcore-lib-xec'

import {
  OrdinaryScriptDelta,
  OrdinaryScriptRefresh,
  UtxoDeleteAdmission,
  UtxoStore,
} from './storage'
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

type ScriptOutput = { row: Utxo; value: string }

function snapshotPrivateKey(key: unknown): PrivateKey {
  try {
    const data: unknown = key instanceof PrivateKey ? key.toObject() : key
    if (data === null || typeof data !== 'object') {
      throw new Error()
    }
    const { bn, compressed, network } = data as Record<string, unknown>
    if (
      typeof bn !== 'string' ||
      !/^[0-9a-f]{1,64}$/i.test(bn) ||
      typeof compressed !== 'boolean' ||
      typeof network !== 'string' ||
      !network
    ) {
      throw new Error()
    }
    return PrivateKey.fromObject({ bn, compressed, network })
  } catch {
    throw new Error('Invalid ordinary script outpoint key')
  }
}

function snapshotScriptOutputs(address: string, outputs: readonly Utxo[]) {
  if (!Array.isArray(outputs)) {
    throw new Error('Invalid ordinary script outpoints')
  }
  const snapshot = new Map<UtxoId, ScriptOutput>()
  for (const output of outputs) {
    const { txId, outputIndex, satoshis, type, frozen, privKey } = output
    if (
      output.address !== address ||
      typeof txId !== 'string' ||
      !/^[0-9a-f]{64}$/.test(txId) ||
      !Number.isInteger(outputIndex) ||
      outputIndex < 0 ||
      outputIndex > 0xffffffff ||
      !Number.isSafeInteger(satoshis) ||
      satoshis < 0 ||
      typeof type !== 'string' ||
      !type ||
      (frozen !== undefined && frozen !== false)
    ) {
      throw new Error('Invalid ordinary script outpoint')
    }
    const row = {
      txId,
      outputIndex,
      satoshis,
      type,
      address,
      privKey: snapshotPrivateKey(privKey),
      frozen,
    }
    const id = calcUtxoId(row)
    const value = JSON.stringify(row)
    const existing = snapshot.get(id)
    if (existing) {
      if (existing.value !== value) {
        throw new Error('Conflicting ordinary script outpoints')
      }
    } else {
      snapshot.set(id, { row, value })
    }
  }
  return snapshot
}

async function readScriptReservation(db: LevelDB, id: UtxoId, address: string) {
  let value: string
  try {
    value = await db.get(id)
  } catch (error) {
    if (
      error !== null &&
      typeof error === 'object' &&
      'type' in error &&
      (error as { type: unknown }).type === 'NotFoundError'
    ) {
      return false
    }
    throw error
  }
  let row: Utxo
  try {
    row = JSON.parse(value)
  } catch {
    throw new Error('Invalid stored ordinary script outpoint')
  }
  if (
    row === null ||
    typeof row !== 'object' ||
    Array.isArray(row) ||
    typeof row.txId !== 'string' ||
    !/^[0-9a-f]{64}$/i.test(row.txId) ||
    !Number.isInteger(row.outputIndex) ||
    row.outputIndex < 0 ||
    row.outputIndex > 0xffffffff ||
    calcUtxoId(row) !== id ||
    row.address !== address ||
    (row.frozen !== undefined && typeof row.frozen !== 'boolean')
  ) {
    throw new Error('Invalid stored ordinary script outpoint')
  }
  return row.frozen === true
}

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
  private eagerMutationRevision = Symbol()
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

  prepareOrdinaryScriptRefresh(
    address: string,
    publish?: (delta: OrdinaryScriptDelta) => void,
  ): OrdinaryScriptRefresh {
    this.assertMutationAdmission()
    if (typeof address !== 'string' || !address) {
      throw new Error('Invalid ordinary script address')
    }
    const db = this.db
    const cache = this.cache
    let submitted = false
    return (outputs, isWalletCurrent) => {
      try {
        if (submitted) {
          throw new Error('Ordinary script refresh already submitted')
        }
        submitted = true
        const snapshot = snapshotScriptOutputs(address, outputs)
        const revision = this.eagerMutationRevision
        const isCurrent = () =>
          isWalletCurrent() &&
          this.openedDb === db &&
          this.cache === cache &&
          this.eagerMutationRevision === revision &&
          !this.opening &&
          !this.loading &&
          !this.closing
        if (!isCurrent()) {
          return Promise.resolve('superseded')
        }
        this.assertMutationAdmission()
        let outcome: 'applied' | 'superseded' = 'superseded'
        const operation = this.enqueue('ordinary script refresh', async () => {
          if (!isCurrent()) {
            return
          }
          this.assertMutationAdmission()

          const removed = new Map<UtxoId, Utxo>()
          const added = new Map<UtxoId, ScriptOutput>()
          for (const [id, row] of cache) {
            if (row.address === address && !row.frozen && !snapshot.has(id)) {
              if (!isCurrent()) {
                return
              }
              if (
                !this.deletedUtxos.has(id) &&
                !(await readScriptReservation(db, id, address))
              ) {
                removed.set(id, row)
              }
            }
          }
          for (const [id, output] of snapshot) {
            if (!isCurrent()) {
              return
            }
            if (
              !cache.has(id) &&
              !this.deletedUtxos.has(id) &&
              !(await readScriptReservation(db, id, address))
            ) {
              added.set(id, output)
            }
          }
          if (!isCurrent()) {
            return
          }

          const operations: LevelDBBatchOperation[] = []
          const removals: UtxoId[] = []
          const additions: OrdinaryScriptDelta['added'][number][] = []
          for (const [id, row] of removed) {
            if (
              cache.get(id) === row &&
              row.address === address &&
              !row.frozen &&
              calcUtxoId(row) === id &&
              !this.deletedUtxos.has(id)
            ) {
              operations.push({ type: 'del', key: id })
              removals.push(id)
            }
          }
          for (const [id, output] of added) {
            if (!cache.has(id) && !this.deletedUtxos.has(id)) {
              operations.push({ type: 'put', key: id, value: output.value })
              additions.push({ id, satoshis: output.row.satoshis })
            }
          }
          if (!isCurrent()) {
            return
          }
          if (operations.length) {
            const persisted = db.batch(operations)
            try {
              for (const id of removals) {
                cache.delete(id)
                this.deletedUtxos.add(id)
              }
              for (const { id } of additions) {
                cache.set(id, added.get(id)!.row)
              }
              publish?.({ added: additions, removed: removals })
            } catch (projectionError) {
              try {
                await persisted
              } catch (cause) {
                const failure = new Error(
                  'Wallet script write and projection failed',
                ) as CausedFailure & { projectionError: unknown }
                failure.cause = cause
                failure.projectionError = projectionError
                throw failure
              }
              throw projectionError
            }
            await persisted
          }
          outcome = 'applied'
        })
        return this.observe(operation.then(() => outcome))
      } catch (error) {
        return this.observe(Promise.reject(error))
      }
    }
  }

  deleteById(id: UtxoId): void {
    void this.admitDelete(id)
  }

  deleteByIdWithReceipt(id: UtxoId): UtxoDeleteAdmission {
    return { settlement: this.admitDelete(id), projectionFailed: false }
  }

  private admitDelete(id: UtxoId): Promise<void> {
    this.assertMutationAdmission()
    const db = this.db
    this.eagerMutationRevision = Symbol()
    this.cache.delete(id)
    this.deletedUtxos.add(id)
    return this.enqueue('delete', () => db.del(id))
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
    this.eagerMutationRevision = Symbol()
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
    this.eagerMutationRevision = Symbol()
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
    this.eagerMutationRevision = Symbol()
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
      this.eagerMutationRevision = Symbol()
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
