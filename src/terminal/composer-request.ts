export const prepareTerminalComposerEvent = 'finney:prepare-terminal-composer'

export type TerminalComposerRequest = {
  owner: string
  peer: string
  role: 'offline' | 'host'
  binding: symbol
  digest: string | null
  status: 'unavailable' | 'missing' | 'draft' | 'prepared'
  linkedDraft?: boolean
}
