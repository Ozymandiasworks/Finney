import assert from 'assert'
import { defineStore } from 'pinia'

import { RegistryHandler } from 'src/cashweb/registry'
import { Wallet } from 'src/cashweb/wallet'
import { displayNetwork, registrys } from '../utils/constants'

import { ForumMessage, ForumMessageEntry } from 'src/cashweb/types/forum'
import { isPersistedForumMessage } from 'src/stores/forum-record'
import {
  InvalidSettingsRowError,
  readSettingsRecord,
} from 'src/stores/settings-record'

export type MessageWithReplies = ForumMessage & {
  replies: MessageWithReplies[]
}

type Topic = string

const owns = (record: object, key: string) =>
  Object.prototype.hasOwnProperty.call(record, key)

const defaultOffering = 100_000_000
// How far back should we fetch messages if we have never fetched?
const defaultFetchDuration = Date.now() - 1000 * 60 * 60 * 24 * 7
const defaultTopics = [
  {
    topic: 'stamp',
    threshold: 0,
    offering: defaultOffering,
    messages: [],
  },
  {
    topic: 'news',
    threshold: 0,
    offering: defaultOffering,
    messages: [],
  },
  {
    topic: 'trading',
    threshold: 0,
    offering: defaultOffering,
    messages: [],
  },
  {
    topic: 'memes',
    threshold: 0,
    offering: defaultOffering,
    messages: [],
  },
  {
    topic: 'help',
    threshold: 0,
    offering: defaultOffering,
    messages: [],
  },
]

export type TopicData = {
  threshold: number
  offering: number
  messages: MessageWithReplies[]
  topic: string
  // Last update in Unix epoch milliseconds.
  lastUpdate?: number
}

export interface State {
  topics: Record<Topic, TopicData>
  messageIndex: Record<string, MessageWithReplies | undefined>
}

export type ReducedTopicData = {
  threshold: number
  offering: number
  // These will be reborn from the messageIndex
  messages: string[]
  topic: string
  // Last update in Unix epoch milliseconds.
  lastUpdate?: number
}

interface ReducedState {
  topics: ReducedTopicData[]
  messageIndex: Record<string, MessageWithReplies | undefined>
}

function validTopicsRow(value: unknown): value is Partial<ReducedState> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (
    'messageIndex' in row &&
    (!row.messageIndex ||
      typeof row.messageIndex !== 'object' ||
      Array.isArray(row.messageIndex) ||
      !Object.entries(row.messageIndex).every(
        ([digest, message]) =>
          isPersistedForumMessage(message) && message.payloadDigest === digest,
      ))
  )
    return false
  if (!('topics' in row)) return true // Supported older root omitted the list.
  if (!Array.isArray(row.topics)) return false
  const names = new Set<string>()
  return row.topics.every(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return false
    const topic = value as Record<string, unknown>
    if (
      typeof topic.topic !== 'string' ||
      topic.topic.length === 0 ||
      names.has(topic.topic)
    )
      return false
    names.add(topic.topic)
    return (
      typeof topic.threshold === 'number' &&
      Number.isFinite(topic.threshold) &&
      typeof topic.offering === 'number' &&
      Number.isFinite(topic.offering) &&
      topic.offering > 0 &&
      Array.isArray(topic.messages) &&
      topic.messages.every(
        id =>
          typeof id === 'string' &&
          !!row.messageIndex &&
          owns(row.messageIndex as object, id),
      ) &&
      (!('lastUpdate' in topic) ||
        (typeof topic.lastUpdate === 'number' &&
          Number.isFinite(topic.lastUpdate)))
    )
  })
}

function hydrateTopics(row: Partial<ReducedState>): State {
  const messageIndex: State['messageIndex'] = Object.assign(
    Object.create(null),
    row.messageIndex ?? {},
  )
  const topics: State['topics'] = Object.create(null)
  for (const topic of defaultTopics) {
    topics[topic.topic] = { ...topic, messages: [] }
  }
  for (const topic of row.topics ?? []) {
    topics[topic.topic] = {
      ...topic,
      messages: topic.messages
        .filter(id => owns(messageIndex, id))
        .map(id => messageIndex[id]) as MessageWithReplies[],
    }
  }
  return { messageIndex, topics }
}

async function restoreTopics(
  storage: Parameters<typeof readSettingsRecord>[0],
) {
  const bytes = await readSettingsRecord(storage, 'topics')
  if (bytes === undefined) {
    return {
      state: hydrateTopics({ topics: [], messageIndex: {} }),
      admission: 'missing' as const,
    }
  }
  try {
    const row: unknown = JSON.parse(bytes)
    if (!validTopicsRow(row)) throw new InvalidSettingsRowError()
    return { state: hydrateTopics(row), admission: 'valid' as const }
  } catch {
    throw new InvalidSettingsRowError()
  }
}

export const useTopicStore = defineStore('topics', {
  state: (): State => ({
    topics: Object.create(null),
    messageIndex: Object.create(null),
  }),
  getters: {
    getMessage(state) {
      return (messageDigest?: string) => {
        if (!messageDigest) {
          return null
        }
        return owns(state.messageIndex, messageDigest)
          ? state.messageIndex[messageDigest]
          : undefined
      }
    },
    getTopics(state) {
      return Object.keys(state.topics)
    },
  },
  actions: {
    deleteTopic(topic: string) {
      if (
        this.settingsAdmission !== 'valid' &&
        this.settingsAdmission !== 'missing'
      )
        return false
      delete this.topics[topic]
      return true
    },
    ensureTopic(topic: string): TopicData {
      if (!this.topics) {
        this.topics = Object.create(null)
      }

      if (!owns(this.topics, topic)) {
        this.topics[topic] = {
          threshold: 0,
          messages: [],
          topic,
          offering: defaultOffering,
          lastUpdate: defaultFetchDuration,
        }
      }
      return this.topics[topic]
    },
    setVoteThreshold(topic: string, voteThreshold: number) {
      const topicState = this.ensureTopic(topic)
      topicState.threshold = voteThreshold
    },
    setEntries(topic: string, messages: ForumMessage[], until: number) {
      const topicState = this.ensureTopic(topic)
      topicState.lastUpdate = until

      const byDigest = new Map<string, MessageWithReplies>()
      for (const message of messages) {
        byDigest.set(message.payloadDigest, { ...message, replies: [] })
      }
      const transformedMessages = [...byDigest.values()]

      const newMessages = transformedMessages.filter(
        m => !owns(this.messageIndex, m.payloadDigest),
      )

      // Update votes for any messages we already had.
      const oldMessages = transformedMessages.filter(m =>
        owns(this.messageIndex, m.payloadDigest),
      )
      for (const newOldMessage of oldMessages) {
        const oldMessage = this.messageIndex[newOldMessage.payloadDigest]
        assert(oldMessage, 'Not possible, typescript hole')
        oldMessage.satoshis = newOldMessage.satoshis
      }

      for (const message of newMessages) {
        this.messageIndex[message.payloadDigest] = message
      }

      // Setup all the reply data
      for (const message of newMessages) {
        if (!message.parentDigest) {
          continue
        }
        if (!owns(this.messageIndex, message.parentDigest)) {
          continue
        }
        const replies = this.messageIndex[message.parentDigest]?.replies
        const found = replies?.some(
          reply => reply.payloadDigest === message.payloadDigest,
        )
        if (found) {
          continue
        }
        this.messageIndex[message.parentDigest]?.replies.push(message)
      }
      // FIXME: Linear search not ideal

      const messagesNewToTopic = transformedMessages
        .map(message => {
          const existingMessageObject = this.messageIndex[message.payloadDigest]
          // We know this is not undefined here, but check
          assert(existingMessageObject)
          return existingMessageObject
        })
        .filter(
          message =>
            !topicState.messages.some(
              oldMessage => message.payloadDigest === oldMessage.payloadDigest,
            ),
        )
      topicState.messages.push(...messagesNewToTopic)
    },
    setMessage(topic: string, newMessage: ForumMessage) {
      if (owns(this.messageIndex, newMessage.payloadDigest)) {
        const oldMessage = this.messageIndex[newMessage.payloadDigest]
        assert(oldMessage, 'Not possible, typescript hole')
        oldMessage.satoshis = newMessage.satoshis
      } else {
        const mesageWithReplies = { ...newMessage, replies: [] }
        this.messageIndex[newMessage.payloadDigest] = mesageWithReplies
      }

      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      const message = this.messageIndex[newMessage.payloadDigest]!
      const topicData = this.ensureTopic(topic)
      if (
        !topicData.messages.some(
          oldMessage => message.payloadDigest === oldMessage.payloadDigest,
        )
      ) {
        topicData.messages.push(message)
      }

      if (!message.parentDigest) {
        return
      }
      if (!owns(this.messageIndex, message.parentDigest)) {
        return
      }
      const replies = this.messageIndex[message.parentDigest]?.replies
      const found = replies?.some(
        reply => reply.payloadDigest === message.payloadDigest,
      )
      if (found) {
        return
      }
      this.messageIndex[message.parentDigest]?.replies.push(message)
    },
    async refreshMessages({
      topic,
      wallet,
    }: {
      topic: string
      wallet: Wallet
    }) {
      const topicData = this.ensureTopic(topic)
      const owner = wallet.stampRestorationBinding
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      // FIXME: We will not be aware of new votes. This will need to be handled
      // through websocket subscriptions on the backend in the future.
      const from = topicData.lastUpdate ?? defaultFetchDuration
      const to = Date.now()
      if (to < from) return
      const entries = await registry.getBroadcastMessages(topic, from, to)
      if (
        !entries ||
        wallet.stampRestorationBinding !== owner ||
        this.topics[topic] !== topicData ||
        (topicData.lastUpdate !== undefined && topicData.lastUpdate > to)
      ) {
        return
      }
      this.setEntries(topic, entries, to)
    },
    async putMessage({
      wallet,
      topic,
      entry,
      parentDigest,
    }: {
      wallet: Wallet
      entry: ForumMessageEntry
      topic: string
      parentDigest?: string
    }) {
      if (
        this.settingsAdmission !== 'valid' &&
        this.settingsAdmission !== 'missing'
      ) {
        throw new Error('Topic settings are not ready')
      }
      const topicData = this.ensureTopic(topic)
      const satoshis = topicData.offering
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
      void this.fetchMessage({ topic, payloadDigest, wallet }).catch(() => {
        console.error('Unable to refresh the submitted forum message')
      })
    },
    async fetchMessage({
      wallet,
      payloadDigest,
      topic,
    }: {
      wallet: Wallet
      payloadDigest: string
      topic: string
    }) {
      if (
        this.settingsAdmission !== 'valid' &&
        this.settingsAdmission !== 'missing'
      )
        return
      const topics = this.topics
      const topicData = owns(topics, topic) ? topics[topic] : undefined
      if (!topicData) return
      const owner = wallet.stampRestorationBinding
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      const message = await registry.getBroadcastMessage(payloadDigest)
      if (
        !message ||
        wallet.stampRestorationBinding !== owner ||
        (this.settingsAdmission !== 'valid' &&
          this.settingsAdmission !== 'missing') ||
        this.topics !== topics ||
        !owns(this.topics, topic) ||
        this.topics[topic] !== topicData
      )
        return
      this.setMessage(topic, message)
      // Need to refetch so we get the right proxy object
      return this.getMessage(payloadDigest)
    },
    async addOffering({
      wallet,
      payloadDigest,
      satoshis,
      topic,
    }: {
      wallet: Wallet
      payloadDigest: string
      satoshis: number
      topic: string
    }) {
      if (
        this.settingsAdmission !== 'valid' &&
        this.settingsAdmission !== 'missing'
      ) {
        throw new Error('Topic settings are not ready')
      }
      const registry = new RegistryHandler({
        wallet,
        networkName: displayNetwork,
        registrys,
      })
      await registry.addOfferings(payloadDigest, satoshis)
      await this.fetchMessage({ topic, payloadDigest, wallet })
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      const reduceState = (): ReducedState => {
        const topics: ReducedTopicData[] = Object.values(state.topics).map(
          topic => ({
            ...topic,
            messages: topic.messages.map(message => message.payloadDigest),
          }),
        )
        return {
          ...state,
          topics,
        }
      }
      const reducedState = reduceState()
      return storage.put('topics', JSON.stringify(reducedState))
    },
    async restore(storage): Promise<Partial<State>> {
      return (await restoreTopics(storage)).state
    },
    restoreWithAdmission: restoreTopics,
  },
})
