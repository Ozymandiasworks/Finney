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

export function stampPrice(utxos: Utxo[]) {
  const amount = utxos
    .filter(Utxo => Utxo.type === 'stamp')
    .reduce((totalSatoshis, stampUtxo) => stampUtxo.satoshis + totalSatoshis, 0)
  return amount
}
