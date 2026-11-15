import type { Utxo } from '../types/utxo'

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

export function parseLiveUtxoIds(response: unknown) {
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

  const utxos = ownDataValue(response, 'utxos')
  if (!Array.isArray(utxos)) {
    throw new Error('Invalid live UTXO response')
  }
  const ids: string[] = []
  for (let idx = 0; idx < utxos.length; idx++) {
    const entry = Object.getOwnPropertyDescriptor(utxos, idx)
    if (!entry || !Object.prototype.hasOwnProperty.call(entry, 'value')) {
      throw new Error('Invalid live UTXO response')
    }
    const outpoint = ownDataValue(entry.value, 'outpoint')
    const txid = ownDataValue(outpoint, 'txid')
    const outIdx = ownDataValue(outpoint, 'outIdx')
    if (
      typeof txid !== 'string' ||
      txid.length !== 64 ||
      !/^[0-9a-f]{64}$/.test(txid) ||
      typeof outIdx !== 'number' ||
      !Number.isInteger(outIdx) ||
      outIdx < 0 ||
      outIdx > 4294967295
    ) {
      throw new Error('Invalid live UTXO response')
    }
    ids.push(txid + '_' + outIdx)
  }
  return Object.freeze(ids)
}

export function stampPrice(utxos: Utxo[]) {
  const amount = utxos
    .filter(Utxo => Utxo.type === 'stamp')
    .reduce((totalSatoshis, stampUtxo) => stampUtxo.satoshis + totalSatoshis, 0)
  return amount
}
