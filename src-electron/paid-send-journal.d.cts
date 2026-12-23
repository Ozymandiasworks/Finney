import type {
  PaidSendEffects,
  PaidSendOutcome,
  PaidSendWrite,
  PreparedPaidSend,
  RelayPaidSendJournal,
} from '../src/cashweb/relay/paid-send'

export class PaidSendJournal implements RelayPaidSendJournal {
  constructor(privateState: {
    get(key: string): Promise<unknown>
    put(key: string, value: unknown): Promise<void>
    batch(operations: PaidSendWrite[]): Promise<void>
  }, owner: string)

  readonly owner: string
  prepare(send: PreparedPaidSend): Promise<string>
  pendingIds(): Promise<string[]>
  pendingExports(destination: string): Promise<PreparedPaidSend[]>
  pendingOutpointIds(): Promise<string[]>
  isCanceled(id: string): Promise<boolean>
  run(id: string, effects: PaidSendEffects, options?: { allowSubmission?: boolean }): Promise<PaidSendOutcome>
}
