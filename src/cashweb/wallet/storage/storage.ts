import { Utxo, UtxoId } from '../../types/utxo'

export function isPaidSendReservation(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 64 &&
    /^[a-f0-9]{64}$/.test(value)
  )
}

export class UtxoResult implements IteratorYieldResult<Utxo> {
  done: false
  value: Utxo

  constructor(value: Utxo) {
    this.done = false
    this.value = value
  }
}

export class UtxoReturnResult
  implements IteratorReturnResult<Utxo | undefined>
{
  done: true
  value: Utxo | undefined

  constructor(value: Utxo | undefined = undefined) {
    this.done = true
    this.value = value
  }
}

export interface OrdinaryScriptDelta {
  readonly added: readonly { id: UtxoId; satoshis: number }[]
  readonly removed: readonly UtxoId[]
}

export type OrdinaryScriptRefresh = (
  outputs: readonly Utxo[],
  isWalletCurrent: () => boolean,
) => Promise<'applied' | 'superseded'>

export function projectOrdinaryScriptDelta(
  state: { balance: number; utxos: Record<UtxoId, number | undefined> },
  { added, removed }: OrdinaryScriptDelta,
) {
  let balance = state.balance
  const utxos = { ...state.utxos }
  let changed = false
  for (const id of removed) {
    if (Object.prototype.hasOwnProperty.call(utxos, id)) {
      balance -= utxos[id] ?? 0
      delete utxos[id]
      changed = true
    }
  }
  for (const { id, satoshis } of added) {
    if (!Object.prototype.hasOwnProperty.call(utxos, id)) {
      utxos[id] = satoshis
      balance += satoshis
      changed = true
    }
  }
  if (changed) {
    state.utxos = utxos
    state.balance = balance
  }
}

export interface UtxoDeleteAdmission {
  readonly settlement: Promise<void>
  readonly projectionFailed: boolean
}

export interface ForwardingInputClaim {
  isCurrent(): boolean
  release(): Promise<void>
}

export type ReceivedOutputSettlement =
  | 'settled'
  | 'superseded'
  | 'tombstoned'
  | 'tracked-unconfirmed'
  | 'conflict'

export interface UtxoStore {
  settleReceivedOutputs?(
    outputs: readonly Utxo[],
    isWalletCurrent: () => boolean,
  ): Promise<ReceivedOutputSettlement>
  prepareOrdinaryScriptRefresh?(address: string): OrdinaryScriptRefresh
  getById(id: UtxoId): Utxo | undefined
  deleteById(id: UtxoId): void
  deleteByIdWithReceipt?(
    id: UtxoId,
    options?: { sync?: boolean },
  ): UtxoDeleteAdmission
  put(outpoint: Utxo): void
  freezeById(outpointId: UtxoId): void
  unfreezeById(outpointId: UtxoId): void

  getUtxoMap(): Map<string, Utxo>
  getSpendableUtxos?(candidates?: readonly Utxo[]): Utxo[]
  claimForwardingInputs?(
    ids: readonly UtxoId[],
    isCurrent: () => boolean,
    transactionId: string,
  ): Promise<ForwardingInputClaim | undefined>
  reservePaidSendInputs?(
    operation: string,
    outputs: readonly Utxo[],
    isCurrent: () => boolean,
  ): Promise<boolean>
  releaseUnsubmittedPaidSendInputs?(
    operation: string,
    ids: readonly UtxoId[],
    isCurrent: () => boolean,
  ): Promise<void>

  utxosIter(): Promise<AsyncIterableIterator<Utxo>>
  frozenUtxosIter(): Promise<AsyncIterableIterator<Utxo>>
  clear(): Promise<void>
}
