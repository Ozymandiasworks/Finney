import type { Utxo } from '../types/utxo'
import { maxXecSatoshis } from '../../utils/constants'

export function calcUtxoId(outpoint: { txId: string; outputIndex: number }) {
  if (outpoint.txId === undefined || outpoint.outputIndex === undefined) {
    throw new Error('Missing values')
  }
  return outpoint.txId + '_' + outpoint.outputIndex
}

export function selectUnspentUtxoIds(
  utxos: readonly { txId: string; outputIndex: number }[],
  utxosAreUnspent: readonly boolean[],
) {
  if (
    !Array.isArray(utxos) ||
    !Array.isArray(utxosAreUnspent) ||
    utxos.length !== utxosAreUnspent.length
  ) {
    throw new Error('Invalid UTXO validation results')
  }
  for (const isUnspent of utxosAreUnspent) {
    if (typeof isUnspent !== 'boolean') {
      throw new Error('Invalid UTXO validation results')
    }
  }
  const ids: string[] = []
  for (let idx = 0; idx < utxos.length; idx++) {
    if (utxosAreUnspent[idx]) {
      ids.push(calcUtxoId(utxos[idx]))
    }
  }
  return Object.freeze(ids)
}

function ownDataValue(record: unknown, key: string): unknown {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) {
    throw new Error('Invalid live UTXO response')
  }
  const field = Object.getOwnPropertyDescriptor(record, key)
  if (!field || !Object.prototype.hasOwnProperty.call(field, 'value')) {
    throw new Error('Invalid live UTXO response')
  }
  return field.value
}

function isCanonicalTxid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    /^[0-9a-f]{64}$/.test(value)
  )
}

function isOutpointIndex(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 4294967295
  )
}

function* readLiveOutpoints(response: unknown) {
  const utxos = ownDataValue(response, 'utxos')
  if (!Array.isArray(utxos)) {
    throw new Error('Invalid live UTXO response')
  }
  for (let idx = 0; idx < utxos.length; idx++) {
    const entry = Object.getOwnPropertyDescriptor(utxos, idx)
    if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'value')) {
      throw new Error('Invalid live UTXO response')
    }
    const row: unknown = entry.value
    const outpoint = ownDataValue(row, 'outpoint')
    const txid = ownDataValue(outpoint, 'txid')
    const outIdx = ownDataValue(outpoint, 'outIdx')
    if (!isCanonicalTxid(txid) || !isOutpointIndex(outIdx)) {
      throw new Error('Invalid live UTXO response')
    }
    yield { row, txId: txid, outputIndex: outIdx }
  }
}

export function parseLiveUtxoIds(response: unknown) {
  const ids: string[] = []
  for (const { txId, outputIndex } of readLiveOutpoints(response)) {
    ids.push(txId + '_' + outputIndex)
  }
  return Object.freeze(ids)
}

export function selectLiveReceivedOutpoint(
  response: unknown,
  expectedScript: string,
  output: Pick<Utxo, 'txId' | 'outputIndex' | 'satoshis'>,
) {
  if (ownDataValue(response, 'outputScript') !== expectedScript) {
    throw new Error('Unexpected received output script')
  }
  if (
    !isCanonicalTxid(output.txId) ||
    !isOutpointIndex(output.outputIndex) ||
    !Number.isSafeInteger(output.satoshis) ||
    output.satoshis <= 0 ||
    output.satoshis > maxXecSatoshis
  ) {
    throw new Error('Invalid received outpoint')
  }

  let seen = false
  let matched: { confirmed: boolean } | null = null
  const expectedSats = BigInt(output.satoshis)
  for (const { row, txId, outputIndex } of readLiveOutpoints(response)) {
    if (txId !== output.txId || outputIndex !== output.outputIndex) continue
    const sats = ownDataValue(row, 'sats')
    const height = ownDataValue(row, 'blockHeight')
    if (
      seen ||
      typeof sats !== 'bigint' ||
      sats < 0 ||
      sats > maxXecSatoshis ||
      typeof height !== 'number' ||
      !Number.isSafeInteger(height) ||
      height < -1
    ) {
      throw new Error('Invalid matching live received outpoint')
    }
    seen = true
    if (sats === expectedSats) matched = { confirmed: height >= 0 }
  }
  return seen ? matched : undefined
}

export function selectLiveStampOutpoint(
  response: unknown,
  expectedScript: string,
  persisted: Pick<Utxo, 'txId' | 'outputIndex' | 'satoshis'>,
) {
  if (ownDataValue(response, 'outputScript') !== expectedScript) {
    throw new Error('Unexpected live stamp output script')
  }
  const {
    txId: persistedTxid,
    outputIndex: persistedIndex,
    satoshis: persistedSats,
  } = persisted
  if (!isCanonicalTxid(persistedTxid) || !isOutpointIndex(persistedIndex)) {
    throw new Error('Invalid persisted stamp outpoint')
  }
  if (
    !Number.isSafeInteger(persistedSats) ||
    persistedSats < 0 ||
    persistedSats > maxXecSatoshis
  ) {
    throw new Error('Invalid persisted stamp amount')
  }

  const persistedId = calcUtxoId({
    txId: persistedTxid,
    outputIndex: persistedIndex,
  })
  const expectedSats = BigInt(persistedSats)
  const seen = new Set<string>()
  const matching: Array<{ txId: string; outputIndex: number }> = []
  let exact: typeof matching[number] | undefined
  for (const { row, txId, outputIndex } of readLiveOutpoints(response)) {
    const sats = ownDataValue(row, 'sats')
    if (typeof sats !== 'bigint' || sats < 0 || sats > maxXecSatoshis) {
      throw new Error('Invalid live stamp output amount')
    }
    const outpoint = { txId, outputIndex }
    const id = calcUtxoId(outpoint)
    if (seen.has(id)) {
      throw new Error('Duplicate live stamp outpoint')
    }
    seen.add(id)
    if (sats === expectedSats) {
      matching.push(outpoint)
      if (id === persistedId) {
        exact = outpoint
      }
    }
  }
  if (exact) {
    return exact
  }
  if (seen.has(persistedId)) {
    throw new Error('Live stamp outpoint amount conflicts with persisted stamp')
  }
  if (matching.length > 1) {
    throw new Error(
      'More than one matching XEC output exists at the received stamp address',
    )
  }
  return matching[0] ?? null
}

export function stampPrice(utxos: Utxo[]) {
  const amount = utxos
    .filter(Utxo => Utxo.type === 'stamp')
    .reduce((totalSatoshis, stampUtxo) => stampUtxo.satoshis + totalSatoshis, 0)
  return amount
}
