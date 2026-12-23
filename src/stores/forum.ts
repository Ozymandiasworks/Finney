import assert from 'assert'
import { defineStore } from 'pinia'
import { uniq } from 'ramda'

import { RegistryHandler } from 'src/cashweb/registry'
import { Wallet } from 'src/cashweb/wallet'
import { displayNetwork, registrys } from '../utils/constants'

import { ForumMessage, ForumMessageEntry } from 'src/cashweb/types/forum'
import type { SortMode } from 'src/utils/sorting'
import { sortModes } from 'src/utils/sorting'
import { isPersistedForumMessage } from 'src/stores/forum-record'
import {
  InvalidSettingsRowError,
  readSettingsRecord,
} from 'src/stores/settings-record'

export type MessageWithReplies = ForumMessage & {
  replies: MessageWithReplies[]
  timestamp: Date | string
}

export interface State {
  messages: MessageWithReplies[]
  index: Record<string, MessageWithReplies | undefined>
  topics: string[]
  selectedTopic: string
  sortMode: SortMode
  duration: number
  voteThreshold: number
}

const owns = (record: object, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key)

const defaultForumState = (): State => ({
  messages: [],
  index: Object.create(null),
  topics: [],
  selectedTopic: '',
  sortMode: 'hot',
  duration: 1000 * 60 * 60 * 24 * 7,
  voteThreshold: 0,
})

function validForumRow(value: unknown): value is Partial<State> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  // Object.assign during publication would treat this own root key as a
  // prototype setter, then omit it from the next serialized settings row.
  if (owns(row, '__proto__')) return false
  return (
    (!('messages' in row) ||
      (Array.isArray(row.messages) &&
        row.messages.every(isPersistedForumMessage))) &&
    (!('index' in row) ||
      (row.index !== null &&
        typeof row.index === 'object' &&
        !Array.isArray(row.index) &&
        Object.entries(row.index).every(
          ([digest, message]) =>
            isPersistedForumMessage(message) &&
            message.payloadDigest === digest,
        ))) &&
    (!('topics' in row) ||
      (Array.isArray(row.topics) &&
        row.topics.every(topic => typeof topic === 'string'))) &&
    (!('selectedTopic' in row) || typeof row.selectedTopic === 'string') &&
    (!('sortMode' in row) || sortModes.includes(row.sortMode as SortMode)) &&
    (!('duration' in row) ||
      (typeof row.duration === 'number' && Number.isFinite(row.duration))) &&
    (!('voteThreshold' in row) ||
      (typeof row.voteThreshold === 'number' &&
        Number.isFinite(row.voteThreshold)))
  )
}

async function restoreForum(storage: Parameters<typeof readSettingsRecord>[0]) {
  const bytes = await readSettingsRecord(storage, 'forum')
  if (bytes === undefined) {
    return { state: defaultForumState(), admission: 'missing' as const }
  }
  try {
    const state: unknown = JSON.parse(bytes)
    if (!validForumRow(state)) throw new InvalidSettingsRowError()
    return {
      state: {
        ...defaultForumState(),
        ...state,
        index: Object.assign(
          Object.create(null),
          (state as Partial<State>).index ?? {},
        ),
      },
      admission: 'valid' as const,
    }
  } catch {
    throw new InvalidSettingsRowError()
  }
}

export const useForumStore = defineStore('forum', {
  state: defaultForumState,
  getters: {
    getMessage(state) {
      return (messageDigest?: string) => {
        if (!messageDigest) {
          return null
        }
        return owns(state.index, messageDigest)
          ? state.index[messageDigest]
          : undefined
      }
    },
  },
  actions: {
    setSortMode(sortMode: SortMode) {
      this.sortMode = sortMode
    },
    setDuration(duration: number) {
      this.duration = duration
    },
    setVoteThreshold(voteThreshold: number) {
      this.voteThreshold = voteThreshold
    },

    setEntries(messages: ForumMessage[]) {
      const additions = new Map<string, MessageWithReplies>()
      for (const message of messages) {
        if (!owns(this.index, message.payloadDigest)) {
          additions.set(message.payloadDigest, { ...message, replies: [] })
        }
      }
      this.messages.push(...additions.values())
      this.index = Object.assign(
        Object.create(null),
        Object.fromEntries(
          this.messages.map(message => [message.payloadDigest, message]),
        ),
      )
      this.topics = uniq(messages.map(message => message.topic))
      for (const message of additions.values()) {
        if (!message.parentDigest) {
          continue
        }
        if (!owns(this.index, message.parentDigest)) {
          continue
        }
        const replies = this.index[message.parentDigest]?.replies
        const found = replies?.some(
          reply => reply.payloadDigest === message.payloadDigest,
        )
        if (found) {
          continue
        }
        this.index[message.parentDigest]?.replies.push(message)
      }
    },
    setMessage(message: ForumMessage) {
      if (owns(this.index, message.payloadDigest)) {
        const oldMessage = this.index[message.payloadDigest]
        assert(oldMessage, 'Not possible, typescript hole')
        oldMessage.satoshis = message.satoshis
        return
      }
      const containsPost = message.entries.some(entry => entry.kind === 'post')
      if (!containsPost) {
        return
      }

      const mesageWithReplies = { ...message, replies: [] }
      this.messages.push(mesageWithReplies)
      this.index = Object.assign(
        Object.create(null),
        Object.fromEntries(
          this.messages.map(message => [message.payloadDigest, message]),
        ),
      )
      this.topics = uniq(this.messages.map(message => message.topic))
      if (!mesageWithReplies.parentDigest) {
        return
      }
      if (!owns(this.index, mesageWithReplies.parentDigest)) {
        return
      }
      const replies = this.index[mesageWithReplies.parentDigest]?.replies
      const found = replies?.some(
        reply => reply.payloadDigest === mesageWithReplies.payloadDigest,
      )
      if (found) {
        return
      }
      this.index[mesageWithReplies.parentDigest]?.replies.push(
        mesageWithReplies,
      )
    },
    setSelectedTopic(topic: string) {
      this.selectedTopic = topic
    },
    pushNewTopic(topic: string) {
      this.topics.push(topic)
    },
    async refreshMessages({ wallet }: { topic: string; wallet: Wallet }) {
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      const from = Date.now() - this.duration
      const entries = await registry.getBroadcastMessages('', from)
      if (!entries) {
        return
      }
      this.setEntries(entries)
    },
    async putMessage({
      wallet,
      entry,
      satoshis,
      topic,
      parentDigest,
    }: {
      wallet: Wallet
      entry: ForumMessageEntry
      satoshis: number
      topic: string
      parentDigest?: string
    }) {
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      const payloadDigest = await registry.createBroadcast(
        topic,
        [entry],
        satoshis,
        parentDigest,
      )
      void this.fetchMessage({ payloadDigest, wallet }).catch(() => {
        console.error('Unable to refresh the submitted forum message')
      })
    },
    async fetchMessage({
      wallet,
      payloadDigest,
    }: {
      wallet: Wallet
      payloadDigest: string
    }) {
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      const message = await registry.getBroadcastMessage(payloadDigest)
      if (!message) {
        return
      }
      this.setMessage(message)
      // Need to refetch so we get the right proxy object
      return this.getMessage(payloadDigest)
    },
    async addOffering({
      wallet,
      payloadDigest,
      satoshis,
    }: {
      wallet: Wallet
      payloadDigest: string
      satoshis: number
    }) {
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      await registry.addOfferings(payloadDigest, satoshis)
      await this.fetchMessage({ payloadDigest, wallet })
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      return storage.put('forum', JSON.stringify(state))
    },
    async restore(storage): Promise<Partial<State>> {
      return (await restoreForum(storage)).state
    },
    restoreWithAdmission: restoreForum,
  },
})
