import type { Utxo } from '../../types/utxo'
import { calcUtxoId } from '../helpers'
import { isPaidSendReservation } from './storage'

interface OutpointCursor {
  next(callback: (error?: unknown, key?: string, value?: string) => void): void
  end(callback: (error?: unknown) => void): void
}

interface OutpointDatabase {
  iterator(options: object): OutpointCursor
}

export class OutpointIterator implements AsyncIterableIterator<Utxo> {
  private db: OutpointDatabase
  private onlyFrozen: boolean
  private cursor?: OutpointCursor
  private busy = false
  private closed = false
  private endRequested = false
  private failure?: Error & { cleanupError?: Error }

  constructor(
    db: OutpointDatabase,
    onlyFrozen = false,
    private readonly assertReadAdmission?: () => void,
    private readonly requireKeyBinding = false,
    private readonly includePaidSendReservations = false,
  ) {
    this.db = db
    this.onlyFrozen = onlyFrozen
  }

  private read(): Promise<{ key?: string; value?: string }> {
    return new Promise((resolve, reject) => {
      this.assertReadAdmission?.()
      const cursor = this.cursor
      if (!cursor) {
        reject(new Error('Outpoint iterator is unavailable'))
        return
      }
      cursor.next((error, key, value) => {
        if (error) {
          reject(new Error('Unable to read outpoint iterator'))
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
      throw this.failure || new Error('Outpoint iterator end not confirmed')
    }
    this.endRequested = true
    try {
      await new Promise<void>((resolve, reject) => {
        cursor.end(error => {
          if (error) {
            reject(new Error('Unable to end outpoint iterator'))
            return
          }
          resolve()
        })
      })
    } catch {
      this.failure = new Error('Unable to end outpoint iterator')
      throw this.failure
    }
    this.closed = true
  }

  private async fail(message: string): Promise<never> {
    const failure: Error & { cleanupError?: Error } = new Error(message)
    try {
      await this.finish()
    } catch {
      failure.cleanupError = new Error('Unable to end outpoint iterator')
    }
    this.failure = failure
    throw failure
  }

  async next(): Promise<IteratorResult<Utxo>> {
    if (this.busy) {
      throw new Error('Outpoint iterator operation already pending')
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
          this.failure = new Error('Unable to open outpoint iterator')
          throw this.failure
        }
      }
      while (true) {
        let record: { key?: string; value?: string }
        try {
          record = await this.read()
        } catch {
          return await this.fail('Unable to read outpoint iterator')
        }
        if (record.key === undefined && record.value === undefined) {
          await this.finish()
          return { done: true, value: undefined }
        }
        let outpoint: Utxo
        try {
          outpoint = JSON.parse(record.value as string)
          if (
            outpoint === null ||
            typeof outpoint !== 'object' ||
            Array.isArray(outpoint)
          ) {
            throw new Error('Invalid stored outpoint')
          }
        } catch {
          return await this.fail('Invalid stored outpoint')
        }
        if (
          this.requireKeyBinding &&
          (typeof outpoint.txId !== 'string' ||
            outpoint.txId.length === 0 ||
            !Number.isInteger(outpoint.outputIndex) ||
            outpoint.outputIndex < 0 ||
            outpoint.outputIndex > 0xffffffff ||
            !Number.isSafeInteger(outpoint.satoshis) ||
            outpoint.satoshis < 0 ||
            (outpoint.frozen !== undefined &&
              typeof outpoint.frozen !== 'boolean') ||
            (outpoint.paidSendReservation !== undefined &&
              (!isPaidSendReservation(outpoint.paidSendReservation) ||
                outpoint.frozen !== true)) ||
            calcUtxoId(outpoint) !== record.key)
        ) {
          return await this.fail('Invalid stored outpoint identity or amount')
        }
        if (
          this.onlyFrozen !== Boolean(outpoint.frozen) &&
          !(this.includePaidSendReservations && outpoint.paidSendReservation)
        ) {
          continue
        }
        return { done: false, value: outpoint }
      }
    } finally {
      this.busy = false
    }
  }

  async return(): Promise<IteratorResult<Utxo>> {
    if (this.busy) {
      throw new Error('Outpoint iterator operation already pending')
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

  [Symbol.asyncIterator](): AsyncIterableIterator<Utxo> {
    return this
  }
}
