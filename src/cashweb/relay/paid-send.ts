import type { ReceivedMessageWrapper } from '../types/user-interface'

export type PaidSendHistory = Omit<ReceivedMessageWrapper, 'copartyPubKey'> & {
  copartyPubKey: string
  spentOutpointIds: string[]
}

export type PreparedPaidSend = {
  destination: string
  envelope: string
  transactions: string[]
  txids: string[]
  history: PaidSendHistory
  reservationVersion?: 1
  offlineFeeSats?: number
}

export type PaidSendEffects = {
  assertOwner(): void
  confirmExport?(send: PreparedPaidSend): Promise<boolean>
  reserveInputs?(id: string): Promise<boolean>
  releaseUnsubmittedInputs?(
    id: string,
    outpoints: readonly string[],
  ): Promise<void>
  submit(transactions: string[]): Promise<string[]>
  lookupAccepted(txids: string[]): Promise<string[]>
  deliver(destination: string, envelope: string): Promise<void>
  materializeHistory(history: PaidSendHistory): Promise<void>
}

export type PaidSendOutcome =
  | 'prepared'
  | 'exported'
  | 'submission-unknown'
  | 'complete'
  | 'canceled'

export type PaidSendOwner = {
  address: string
  network: string
  relayUrl: string
}
export type PaidSendWrite = { type: 'put'; key: string; value: unknown }

export interface PaidSendRecordsBridge {
  challenge(owner: PaidSendOwner): Promise<{ owner: string; nonce: string }>
  authenticate(proof: { publicKey: string; signature: string }): Promise<string>
  read(capability: string, key: string): Promise<unknown>
  walletInputs(capability: string): Promise<string[]>
  write(capability: string, operations: PaidSendWrite[]): Promise<void>
}

export interface RelayPaidSendJournal {
  readonly owner: string
  prepare(send: PreparedPaidSend): Promise<string>
  prepareAndRun?(
    send: PreparedPaidSend,
    effects: PaidSendEffects,
  ): Promise<PaidSendOutcome>
  pendingIds(): Promise<string[]>
  pendingExports?(destination: string): Promise<PreparedPaidSend[]>
  pendingOutpointIds(): Promise<string[]>
  isCanceled(id: string): Promise<boolean>
  run(
    id: string,
    effects: PaidSendEffects,
    options?: { allowSubmission?: boolean },
  ): Promise<PaidSendOutcome>
}
