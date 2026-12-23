import { defineStore } from 'pinia'
import { readSettingsRecord } from './settings-record'

export interface State {
  token: string | null
}

export const useRelayClientStore = defineStore('relayClient', {
  state: (): State => ({ token: null }),
  actions: {
    setToken(token: string) {
      this.token = token
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      return storage.put('relayClient', JSON.stringify(state))
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async restore(storage): Promise<Partial<State>> {
      const record = await readSettingsRecord(storage, 'relayClient')
      return record === undefined ? {} : (JSON.parse(record) as Partial<State>)
    },
  },
})
