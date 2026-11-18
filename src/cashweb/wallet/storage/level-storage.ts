/* eslint-disable @typescript-eslint/no-explicit-any */
import level, { LevelDB } from 'level'
import { join } from 'path'

import { UtxoStore } from './storage'
import { OutpointIterator } from './outpoint-iterator'
import { closeDatabases } from '../../relay/storage/close-databases'
import { calcUtxoId } from '../helpers'
import { Utxo, UtxoId } from 'src/cashweb/types/utxo'

const metadataKeys = {
  schemaVersion: 'schemaVersion',
  lastServerTime: 'lastServerTime',
}

const currentSchemaVersion = 1

export class LevelUtxoStore implements UtxoStore {
  private utxoDbLocation: string
  private metadataDbLocation: string
  private schemaVersion?: number
  private openedDb?: LevelDB
  private openedMetadataDb?: LevelDB
  private cache: Map<UtxoId, Utxo>
  private deletedUtxos: Set<UtxoId>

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
    if (this.openedDb || this.openedMetadataDb) {
      throw new Error('Wallet databases already opened')
    }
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
    }
  }

  async Close() {
    await closeDatabases(this.openedDb, this.openedMetadataDb)
    this.openedDb = undefined
    this.openedMetadataDb = undefined
    this.schemaVersion = undefined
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

  deleteById(id: UtxoId) {
    this.cache.delete(id)
    this.deletedUtxos.add(id)
    // TODO: Handle errors here.
    this.db
      .del(id)
      .catch(err => console.error('Trying to delete already deleted utxo', err))
  }

  put(outpoint: Utxo) {
    const index = calcUtxoId(outpoint)
    if (this.deletedUtxos.has(index)) {
      return
    }
    this.cache.set(index, outpoint)
    this.db.put(index, JSON.stringify(outpoint))
  }

  freezeById(utxoId: UtxoId) {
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

  unfreezeById(utxoId: UtxoId) {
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
      if (err.type === 'NotFoundError') {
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

  async loadData(): Promise<void> {
    const staged = new Map<UtxoId, Utxo>()
    const outpointIterator = await this.utxosIter()
    for await (const outpoint of outpointIterator) {
      staged.set(calcUtxoId(outpoint), outpoint)
    }
    // Publish only after the complete load succeeds.
    for (const [id, outpoint] of staged) {
      this.cache.set(id, outpoint)
    }
  }

  /**
   * This will delete everything in the store! Don't call it by accident!
   */
  async clear() {
    this.cache = new Map<UtxoId, Utxo>()
    this.deletedUtxos = new Set<UtxoId>()
    await this.db.clear()
    await this.getMetadataDatabase().clear()
    this.schemaVersion = undefined
  }
}
