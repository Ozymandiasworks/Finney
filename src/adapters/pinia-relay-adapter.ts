import { RelayClient } from '../cashweb/relay'
import { defaultRelayUrl, networkName } from '../utils/constants'
import { getLevelMessageStore } from './level-message-store'
import { toRaw, reactive } from 'vue'
import { Wallet } from 'src/cashweb/wallet'
import { useContactStore } from 'src/stores/contacts'
import { useChatStore } from 'src/stores/chats'
import {
  desktopPaidSendJournal,
  restoreProtectedPaidSendInputs,
} from './desktop-paid-send'

export async function getRelayClient({
  wallet,
  relayUrl = defaultRelayUrl,
}: {
  wallet: Wallet
  relayUrl: string
}) {
  const contacts = useContactStore()
  const chats = useChatStore()

  const observables = reactive({ connected: false })
  const paidSendRecords =
    typeof window === 'undefined' ? undefined : window.paidSendRecords
  if (paidSendRecords) {
    try {
      await restoreProtectedPaidSendInputs(
        paidSendRecords,
        wallet,
        networkName,
        relayUrl,
      )
    } catch {
      console.error('Unable to restore protected wallet inputs')
    }
  }
  const client = new RelayClient(relayUrl, wallet, {
    getPubKey: address => {
      const destPubKey = contacts.getPubKey(address)
      return destPubKey ?? null
    },
    networkName,
    messageStore: await getLevelMessageStore(),
    getPaidSendJournal:
      paidSendRecords &&
      (owner =>
        desktopPaidSendJournal(
          paidSendRecords,
          owner,
          wallet,
          networkName,
          relayUrl,
        )),
  })
  client.events.on('disconnected', () => {
    observables.connected = false
  })
  client.events.on('error', () => {
    console.error('Relay connection error')
  })
  client.events.on('opened', () => {
    observables.connected = true
  })
  client.events.on(
    'messageSending',
    ({
      address,
      senderAddress,
      index,
      items,
      outpoints,
      // transactions,
      previousHash,
    }) => {
      chats.sendMessageLocal({
        address,
        senderAddress,
        index,
        items,
        outpoints: toRaw(outpoints),
        // transactions,
        previousHash,
        status: 'sending',
      })
    },
  )
  client.events.on(
    'messageSendError',
    ({
      address,
      senderAddress,
      index,
      items,
      outpoints,
      // transactions,
      previousHash,
      deliveryPending,
      submissionUnknown,
      historyPending,
    }) => {
      // A payment can fail before its message has a digest or a history row.
      if (!index) return
      chats.sendMessageLocal({
        address,
        senderAddress,
        index,
        items,
        outpoints: toRaw(outpoints),
        // transactions,
        previousHash,
        status: historyPending
          ? 'history-pending'
          : deliveryPending
          ? 'delivery-pending'
          : submissionUnknown
          ? 'submission-unknown'
          : 'send-failed-before-payment',
      })
    },
  )
  client.events.on(
    'messageSent',
    ({
      address,
      senderAddress,
      index,
      items,
      outpoints,
      // transactions,
      previousHash,
    }) => {
      chats.sendMessageLocal({
        address,
        senderAddress,
        index,
        items,
        outpoints: toRaw(outpoints),
        // transactions,
        previousHash,
        status: 'confirmed',
      })
    },
  )
  client.events.on('receivedMessages', messages => {
    void chats.receiveMessages(messages).catch(() => {
      console.error('Unable to display received messages')
    })
  })
  client.events.on('paidSendRecovered', message => {
    void chats
      .receiveMessages([message])
      .catch(() => console.error('Unable to display recovered send'))
  })

  // Received stamp private keys are deterministic and intentionally are not
  // serialized with messages. Reconstruct them into the live wallet on every
  // startup so persisted received stamps remain spendable after restart.
  try {
    await client.rehydrateReceivedStampUtxos()
  } catch {
    console.error('Unable to rehydrate received stamp UTXOs')
  }

  return { client, observables }
}
