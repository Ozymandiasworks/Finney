import { defineStore } from 'pinia'
import { readSettingsRecord } from './settings-record'

export interface State {
  profile: {
    name?: string
    bio?: string
    avatar?: string
  }
  inbox: {
    acceptancePrice?: number
  }
}

export const useProfileStore = defineStore('myProfile', {
  state: (): State => ({ profile: {}, inbox: {} }),
  actions: {
    setRelayData(relayData: State) {
      this.profile = relayData.profile
      this.inbox = relayData.inbox
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      return storage.put('myProfile', JSON.stringify(state))
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async restore(storage): Promise<Partial<State>> {
      const record = await readSettingsRecord(storage, 'myProfile')
      return record === undefined ? {} : (JSON.parse(record) as Partial<State>)
    },
  },
})
