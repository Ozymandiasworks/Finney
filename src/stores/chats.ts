import assert from 'assert'
import { defineStore } from 'pinia'

import {
  defaultStampAmount,
  displayNetwork,
  STORE_SCHEMA_VERSION,
} from '../utils/constants'
import { stampPrice } from '../cashweb/wallet/helpers'
import { desktopNotify } from '../utils/notifications'
import { getLevelMessageStore } from '../adapters/level-message-store'
import { toDisplayAddress } from '../utils/address'
import { formatBalance } from '../utils/formatting'
import { Utxo } from 'src/cashweb/types/utxo'
import type {
  Message,
  MessageItem,
  TextItem,
  ImageItem,
  StealthItem,
} from 'src/cashweb/types/messages'
import type { ReceivedMessageWrapper } from 'src/cashweb/types/user-interface'
import { useProfileStore } from './my-profile'
import { useContactStore } from './contacts'
import { readSettingsRecord } from './settings-record'
import { mapObjIndexed, pathOr } from 'ramda'

export type ChatMessage = Message & { payloadDigest: string }

type ChatState = {
  address: string
  messages: ChatMessage[]
  totalUnreadMessages: number
  totalUnreadValue: number
  totalValue: number
  lastReceived: number
  lastRead: number
  stampAmount: number
}

const defaultContactObject: Omit<ChatState, 'messages' | 'address'> = {
  stampAmount: defaultStampAmount,
  totalUnreadMessages: 0,
  totalUnreadValue: 0,
  totalValue: 0,
  lastReceived: 0,
  lastRead: 0,
}

export interface State {
  activeChatAddr: string | null
  chats: Record<string, ChatState | undefined>
  messages: Record<string, ChatMessage | undefined>
  lastReceived: number | null
}

export const defaultChatsState: State = {
  chats: {},
  messages: {},
  lastReceived: null,
  activeChatAddr: null,
}

export function resetChatHistory(chats: State['chats']) {
  return {
    chats: Object.fromEntries(
      Object.entries(chats).map(([address, chat]) => {
        assert(chat, 'Not possible')
        return [address, { ...chat, messages: [] }]
      }),
    ),
    messages: {},
    lastReceived: null,
  }
}

export type RestorableState = {
  activeChatAddr: string | null
  chats: Record<string, ChatState | undefined>
  messages: Record<string, Message | undefined>
  lastReceived: number | null
}

export async function rehydateChat(chatState: RestorableState): Promise<State> {
  if (!chatState) {
    return defaultChatsState
  }

  const chats: Record<string, ChatState> = {}
  const messages: Record<string, ChatMessage> = {}

  if (chatState.chats) {
    for (const [contactAddress, contact] of Object.entries(chatState.chats)) {
      assert(
        contact,
        'This is impossible, but typescript has a type hole that has to be asserted around',
      )
      chats[contactAddress] = {
        address: contactAddress,
        messages: [],
        totalUnreadMessages: 0,
        totalUnreadValue: 0,
        totalValue: 0,
        lastReceived: contact.lastReceived,
        lastRead: contact.lastRead ?? 0,
        stampAmount: contact.stampAmount,
      }
    }
  }
  const localStore = await getLevelMessageStore()

  const messageIterator = await localStore.getKeyBoundIterator()

  // Todo, this rehydrate stuff is common to receiveMessage
  for await (const messageWrapper of messageIterator) {
    if (!messageWrapper.message) {
      continue
    }
    const { index, message: newMsg, copartyAddress } = messageWrapper
    assert(newMsg.outbound !== undefined, 'outbound is not defined')
    assert(newMsg.status !== undefined, 'status is not defined')
    assert(newMsg.receivedTime !== undefined, 'receivedTime is not defined')
    assert(newMsg.serverTime !== undefined, 'serverTime is not defined')
    assert(newMsg.items !== undefined, 'items is not defined')
    assert(newMsg.outpoints !== undefined, 'outpoints is not defined')
    assert(newMsg.senderAddress !== undefined, 'senderAddress is not defined')

    const message = { payloadDigest: index, ...newMsg }
    if (!chats[copartyAddress]) {
      chats[copartyAddress] = {
        ...defaultContactObject,
        messages: [],
        address: copartyAddress,
      }
    }
    const chat = chats[copartyAddress]
    messages[index] = message
    assert(chat, 'Missing chat for message')
    chat.messages.push(message)
    chat.lastReceived = Math.max(chat.lastReceived ?? 0, message.serverTime)
    const messageValue =
      stampPrice(message.outpoints) +
      message.items.reduce((totalValue, entry) => {
        switch (entry.type) {
          case 'stealth':
            return totalValue + entry.amount
          default:
            return totalValue
        }
      }, 0)
    if (!newMsg.outbound && chat.lastRead < message.serverTime) {
      chat.totalUnreadValue += messageValue
      chat.totalUnreadMessages += 1
    }
    chatState.lastReceived = Math.max(
      chatState.lastReceived ?? 0,
      message.serverTime,
    )
    chat.totalValue += messageValue
  }

  // Resort chats
  for (const contactAddress in chats) {
    chats[contactAddress]?.messages.sort(
      (messageA, messageB) => messageA.serverTime - messageB.serverTime,
    )
  }
  return {
    chats,
    messages,
    activeChatAddr: chatState.activeChatAddr,
    lastReceived: chatState.lastReceived,
  }
}

export const useChatStore = defineStore('chats', {
  state: (): State => ({ ...defaultChatsState }),
  getters: {
    getMessageByPayload: state => (payloadDigest: string) => {
      if (!state.messages) {
        return null
      }
      return state.messages[payloadDigest]
    },
    getNumUnread: state => (address: string) => {
      const displayAddress = toDisplayAddress(address)

      return state.chats[displayAddress]
        ? state.chats[displayAddress]?.totalUnreadMessages
        : 0
    },
    totalUnread(state) {
      return Object.values(state.chats)
        .map(chat => chat?.totalUnreadMessages ?? 0)
        .reduce((acc, val) => acc + val, 0)
    },
    getSortedChatOrder(state) {
      const sortedOrder = Object.values(state.chats).sort(
        (contactA, contactB) => {
          assert(contactA && contactB, 'Make typescript happy')
          if (contactB.totalUnreadValue - contactA.totalUnreadValue !== 0) {
            return contactB.totalUnreadValue - contactA.totalUnreadValue
          }

          if (contactB.totalValue - contactA.totalValue !== 0) {
            return contactB.totalValue - contactA.totalValue
          }

          if (contactB.lastRead !== contactA.lastRead) {
            return (contactB.lastRead ?? 0) - (contactA.lastRead ?? 0)
          }

          if (
            contactB.totalUnreadMessages - contactA.totalUnreadMessages !==
            0
          ) {
            return contactB.totalUnreadMessages - contactA.totalUnreadMessages
          }

          // No other tiebreakers
          return 0
        },
      )
      return sortedOrder
    },
    lastRead: state => (address: string) => {
      const displayAddress = toDisplayAddress(address)

      return state.chats[displayAddress]?.lastRead ?? 0
    },
    getStampAmount: state => (address: string) => {
      const displayAddress = toDisplayAddress(address)
      const chat = state.chats[displayAddress]
      if (!chat) {
        return defaultStampAmount
      }

      return chat.stampAmount ?? defaultStampAmount
    },
    getLatestMessage: state => (address: string) => {
      const displayAddress = toDisplayAddress(address)
      const nopInfo = {
        outbound: false,
        text: '',
      }
      const chat = state.chats[displayAddress]
      if (!chat) {
        return nopInfo
      }

      const nMessages = Object.keys(chat.messages).length
      if (nMessages === 0) {
        return nopInfo
      }

      const lastMessage = chat.messages[chat.messages.length - 1]
      const items = lastMessage.items
      const lastItem = items[items.length - 1]

      if (!lastItem) {
        console.error(displayAddress)
        return null
      }
      if (lastItem.type === 'text') {
        const info = {
          outbound: lastMessage.outbound,
          text: lastItem.text,
        }
        return info
      }

      if (lastItem.type === 'image') {
        const info = {
          outbound: lastMessage.outbound,
          text: 'Sent image',
        }
        return info
      }

      if (lastItem.type === 'stealth') {
        const info = {
          outbound: lastMessage.outbound,
          text: 'Sent XEC',
        }
        return info
      }

      return nopInfo
    },
    getLastReceived(state) {
      return state.lastReceived
    },
  },
  actions: {
    deleteMessage({
      address,
      payloadDigest,
    }: {
      address: string
      payloadDigest: string
    }) {
      const displayAddress = toDisplayAddress(address)

      const chat = this.chats[displayAddress]
      if (!chat) {
        return
      }
      const msgIndex = chat.messages.findIndex(
        msg => msg.payloadDigest === payloadDigest,
      )
      if (msgIndex < 0) {
        return
      }
      delete this.messages[payloadDigest]
      chat.messages.splice(msgIndex, 1)
    },
    readAll(address: string) {
      const displayAddress = toDisplayAddress(address)
      const chat = this.chats[displayAddress]
      if (!chat) {
        console.error('Trying to readAll messages from non-existant contact')
        return
      }
      const values = chat.messages
      if (values.length === 0) {
        chat.lastRead = 0
      } else {
        chat.lastRead = Math.max(
          values[values.length - 1].serverTime,
          chat.lastRead ?? 0,
        )
      }
      chat.totalUnreadMessages = 0
      chat.totalUnreadValue = 0
    },
    sendMessageLocal({
      address,
      senderAddress,
      index: payloadDigest,
      items,
      outpoints = [],
      status = 'pending',
      previousHash = null,
    }: {
      address: string
      senderAddress: string
      index: string
      items: MessageItem[]
      outpoints: Utxo[]
      status: string
      previousHash: string | null
    }) {
      const displayAddress = toDisplayAddress(address)
      const timestamp = Date.now()
      const newMsg = {
        outbound: true,
        status,
        items,
        serverTime: timestamp,
        receivedTime: timestamp,
        outpoints,
        senderAddress,
        messageHash: payloadDigest,
      }
      assert(newMsg.outbound !== undefined, 'outbound is not defined')
      assert(newMsg.status !== undefined, 'status is not defined')
      assert(newMsg.receivedTime !== undefined, 'receivedTime is not defined')
      assert(newMsg.serverTime !== undefined, 'serverTime is not defined')
      assert(newMsg.items !== undefined, 'items is not defined')
      assert(newMsg.outpoints !== undefined, 'outpoints is not defined')
      assert(newMsg.senderAddress !== undefined, 'senderAddress is not defined')

      if (previousHash && previousHash in this.messages) {
        if (
          !Object.prototype.hasOwnProperty.call(this.messages, previousHash)
        ) {
          return
        }
        const previousMessage = this.messages[previousHash]
        if (
          !previousMessage ||
          !Object.prototype.hasOwnProperty.call(this.chats, displayAddress)
        ) {
          return
        }
        const addressedChat = this.chats[displayAddress]
        if (!addressedChat || !Array.isArray(addressedChat.messages)) {
          return
        }
        let matches = 0
        for (const candidate of Object.values(this.chats)) {
          if (!candidate || !Array.isArray(candidate.messages)) {
            return
          }
          for (const msg of candidate.messages) {
            if (
              !msg ||
              typeof msg !== 'object' ||
              typeof msg.payloadDigest !== 'string'
            ) {
              return
            }
            if (msg.payloadDigest === previousHash) {
              matches++
            }
          }
        }
        // Ordinary insertion and rehydration share the same message object
        // between the global index and the addressed chat's message list.
        if (
          matches !== 1 ||
          !addressedChat.messages.some(
            msg =>
              msg === previousMessage && msg.payloadDigest === previousHash,
          ) ||
          previousMessage.payloadDigest !== previousHash
        ) {
          return
        }
      }

      const message = { payloadDigest: payloadDigest, ...newMsg }
      if (payloadDigest in this.messages) {
        const existingMessage = this.messages[payloadDigest]
        assert(existingMessage, 'For great typescript')
        // we have the message already, just need to update some fields and return
        this.messages[payloadDigest] = Object.assign(existingMessage, message)
        return
      }

      // A contact can exist before its Pinia chat state has ever been created.
      // The legacy code treated every missing chat as a self-send and returned,
      // which made successful outbound messages invisible on the sender side.
      let chat = this.chats[displayAddress]
      if (!chat) {
        const senderDisplayAddress = toDisplayAddress(senderAddress)
        if (senderDisplayAddress === displayAddress) {
          // Preserve the inherited self-send behavior.
          return
        }
        chat = {
          ...defaultContactObject,
          messages: [],
          address: displayAddress,
        }
        this.chats[displayAddress] = chat
      }

      if (previousHash && previousHash in this.messages) {
        // we have the message already, just need to update some fields and return
        const msgIndex = chat.messages.findIndex(
          msg => msg.payloadDigest === previousHash,
        )
        if (msgIndex < 0) {
          return
        }
        chat.messages.splice(msgIndex, 1)
        delete this.messages[payloadDigest]
        return
      }

      this.messages[payloadDigest] = message
      chat.messages.push(message)
      chat.lastRead = Date.now()
    },
    clearChat(address: string) {
      const displayAddress = toDisplayAddress(address)

      const chat = this.chats[displayAddress]
      if (!chat) {
        return
      }
      chat.messages = []
    },
    deleteChat(address: string) {
      const displayAddress = toDisplayAddress(address)
      if (this.activeChatAddr === displayAddress) {
        this.activeChatAddr = null
      }
      delete this.chats[displayAddress]
    },
    setStampAmount({
      address,
      stampAmount,
    }: {
      address: string
      stampAmount: number
    }) {
      const chat = this.chats[address]
      if (!chat) {
        console.error('attempting to set stamp amount for non-existant contact')
        return
      }
      chat.stampAmount = Math.trunc(stampAmount)
    },
    setActiveChat(address: string | null) {
      // make sure address is defined, e.g. Forum is undefined
      if (!address) {
        this.activeChatAddr = null
        return
      }

      const displayAddress = toDisplayAddress(address)
      if (!(displayAddress in this.chats)) {
        this.chats[displayAddress] = {
          ...defaultContactObject,
          messages: [],
          address: displayAddress,
        }
      }
      this.activeChatAddr = displayAddress
      this.readAll(address)
      void useContactStore().refresh(address)
    },
    async receiveMessages(messageWrappers: ReceivedMessageWrapper[]) {
      const applied: { wrapper: ReceivedMessageWrapper; stored: Message }[] = []
      for (const wrapper of messageWrappers) {
        const {
          copartyAddress,
          index,
          message: newMsg,
        }: { copartyAddress: string; index: string; message: Message } = wrapper

        assert(newMsg.outbound !== undefined, 'outbound is not defined')
        assert(newMsg.status !== undefined, 'status is not defined')
        assert(newMsg.receivedTime !== undefined, 'receivedTime is not defined')
        assert(newMsg.serverTime !== undefined, 'serverTime is not defined')
        assert(newMsg.items !== undefined, 'items is not defined')
        assert(newMsg.outpoints !== undefined, 'outpoints is not defined')
        assert(
          newMsg.senderAddress !== undefined,
          'senderAddress is not defined',
        )
        assert(copartyAddress !== undefined, 'address is not defined')
        assert(index !== undefined, 'index is not defined')
        const displayAddress = toDisplayAddress(copartyAddress)

        const message = { payloadDigest: index, ...newMsg }
        if (index in this.messages) {
          const existingMessage = this.messages[index]
          assert(existingMessage, 'For great typescript')
          // Mutate the object so that it striggers reactivity
          this.messages[index] = Object.assign(existingMessage, message)
          // We should already have created the chat if we have the message
          continue
        }
        // We don't need reactivity here
        this.messages[index] = message
        if (!(displayAddress in this.chats)) {
          // We do need reactivity to create a new chat
          this.chats[displayAddress] = {
            ...defaultContactObject,
            messages: [],
            address: displayAddress,
          }
        }
        const chat = this.chats[displayAddress]
        assert(chat, 'not possible')

        // TODO: Better indexing
        chat.messages.push(message)
        chat.lastReceived = Math.max(chat.lastReceived ?? 0, message.serverTime)
        const messageValue =
          stampPrice(message.outpoints) +
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          message.items.reduce((totalValue: number, entry: any) => {
            switch (entry.type) {
              case 'stealth':
                return totalValue + entry.amount
              default:
                return totalValue
            }
          }, 0)
        if (displayAddress === this.activeChatAddr) {
          chat.lastRead = Math.max(chat.lastRead ?? 0, message.serverTime)
        } else if (!message.outbound && chat.lastRead < message.serverTime) {
          chat.totalUnreadValue += messageValue
          chat.totalUnreadMessages += 1
        }
        this.lastReceived = Math.max(this.lastReceived ?? 0, message.serverTime)
        chat.totalValue += messageValue
        const stored = this.messages[index]
        if (stored) applied.push({ wrapper, stored })
      }

      for (const { wrapper, stored } of applied) {
        const {
          index,
          outbound,
          copartyAddress,
          copartyPubKey,
          stampValue,
          message: newMsg,
        } = wrapper
        if (this.messages[index] !== stored) continue

        try {
          const contacts = useContactStore()
          if (!contacts.isContact(copartyAddress)) {
            contacts.addLoadingContact({
              address: copartyAddress,
              pubKey: copartyPubKey,
            })
            await contacts.refresh(copartyAddress)
          }
          if (this.messages[index] !== stored) continue

          const acceptancePrice = useProfileStore().inbox.acceptancePrice ?? 0
          const lastRead = this.lastRead(copartyAddress)
          if (
            document.hasFocus() ||
            outbound ||
            stampValue < acceptancePrice ||
            lastRead > newMsg.serverTime ||
            messageWrappers.length !== 1
          ) {
            continue
          }

          const contact = contacts.getContact(copartyAddress)
          if (!contact?.notify) continue
          const text = newMsg.items.find(item => item.type === 'text') as
            | TextItem
            | undefined
          const stealth = newMsg.items.find(item => item.type === 'stealth') as
            | StealthItem
            | undefined
          const image = newMsg.items.find(item => item.type === 'image') as
            | ImageItem
            | undefined
          const amount = stealth?.amount ?? 0
          const balancePrefix = amount > 0 ? `[${formatBalance(amount)}] ` : ''
          const imagePrefix = image?.image ? '[Image] ' : ''
          desktopNotify(
            contact.profile.name ?? 'Unknown',
            balancePrefix + imagePrefix + (text?.text ?? ''),
            contact.profile.avatar ?? '',
            async () => (this.activeChatAddr = copartyAddress),
          )
        } catch {
          console.error('Unable to prepare incoming message notification')
        }
      }
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      const chats = {
        activeChatAddr: pathOr(undefined, ['activeChatAddr'], state),
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        chats: mapObjIndexed((addressData: Record<string, unknown>) => {
          return {
            ...addressData,
            // Overwrite messages because storing them would be prohibitive.
            messages: [],
          }
        }, state.chats),
        messages: {},
        lastReceived: state.lastReceived ?? 0,
      }
      return storage.put('chats', JSON.stringify(chats))
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async restore(storage, metadata): Promise<Partial<State>> {
      const chats = (await readSettingsRecord(storage, 'chats')) ?? '{}'
      const deserializedChats = JSON.parse(chats) as RestorableState

      const invalidStore =
        metadata.networkName !== displayNetwork ||
        metadata.version !== STORE_SCHEMA_VERSION
      if (invalidStore) {
        return { ...defaultChatsState }
      }

      const rehydratedChat = await rehydateChat(deserializedChats)

      return rehydratedChat
    },
  },
})
