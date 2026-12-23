import { PrivateKey } from 'bitcore-lib-xec'

export interface Utxo {
  address: string
  privKey: PrivateKey // This is okay, we don't add it to the wallet.
  satoshis: number
  txId: string
  outputIndex: number
  type: string
  frozen?: boolean
  paidSendReservation?: string
}

export type UtxoId = string
