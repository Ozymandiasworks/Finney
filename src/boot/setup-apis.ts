/* eslint-disable @typescript-eslint/no-explicit-any */

import {
  defaultRelayUrl,
  chronikServers,
  networkName,
} from '../utils/constants'
import { Wallet } from '../cashweb/wallet'
import { getRelayClient } from '../adapters/pinia-relay-adapter'
import { getLevelUtxoStore } from '../adapters/level-utxo-store'
import { boot } from 'quasar/wrappers'
import { Utxo, UtxoId } from 'src/cashweb/types/utxo'
import { reactive } from 'vue'
import {
  projectOrdinaryScriptDelta,
  UtxoStore,
} from 'src/cashweb/wallet/storage/storage'
import { ChronikClient, WsEndpoint } from 'chronik-client'
import { useWalletStore } from 'src/stores/wallet'
import { useProfileStore } from 'src/stores/my-profile'
import { useRelayClientStore } from 'src/stores/relay-client'
import {
  isLocalDevelopmentUrl,
  LOCAL_DEVELOPMENT_TOKEN,
} from 'src/utils/local-development'
import { useContactStore } from 'src/stores/contacts'
import { useAppearanceStore } from 'src/stores/appearance'
import { useForumStore } from 'src/stores/forum'
import { useTopicStore } from 'src/stores/topics'
import { useRelayClient, useWallet } from 'src/utils/clients'
import { useChatStore } from 'src/stores/chats'

function instrumentIndexerClient({
  chronikWs,
  observables,
}: {
  chronikWs: WsEndpoint
  observables: { connected: boolean }
}) {
  chronikWs.onConnect = () => {
    console.log('chronik connected')
    observables.connected = true
  }

  chronikWs.onReconnect = () => {
    console.log('chronik disconnected')
    observables.connected = false
  }

  chronikWs.onError = err => console.error('Chronik error:', err)
}

function createAndBindNewIndexerClient({
  observables,
  wallet,
}: {
  observables: any
  wallet: Wallet
}) {
  const chronikConf =
    chronikServers[Math.floor(Math.random() * chronikServers.length)]
  console.log('Using chronik server:', chronikConf)
  try {
    const chronikClient = new ChronikClient([chronikConf.url])
    void chronikClient
      .blockchainInfo()
      .then(() => console.log('Chronik HTTP connected'))
      .catch(err => console.error('Chronik HTTP unavailable:', err))
    const chronikWs = chronikClient.ws({})

    instrumentIndexerClient({
      chronikWs,
      observables,
    })
    console.log('setting chronik client')
    wallet.setChronik({ chronikClient, chronikWs })
    wallet.init()
  } catch (err: any) {
    console.log(err.message)
  }
}

export async function getWalletClient() {
  const utxoStore = await getLevelUtxoStore()
  const wallet = useWalletStore()
  // FIXME: This shouldn't be necessary, but the GUI needs real time
  // balance updates. In the future, we should just aggregate a total over time here.
  const storageAdapter: UtxoStore = {
    prepareOrdinaryScriptRefresh(address) {
      return utxoStore.prepareOrdinaryScriptRefresh(address, delta => {
        wallet.$patch(state => projectOrdinaryScriptDelta(state, delta))
      })
    },
    settleReceivedOutputs(outputs, isWalletCurrent) {
      return utxoStore.settleReceivedOutputs(
        outputs,
        isWalletCurrent,
        delta => {
          wallet.$patch(state => projectOrdinaryScriptDelta(state, delta))
        },
      )
    },
    getById(id: UtxoId) {
      return utxoStore.getById(id)
    },
    deleteById(id: UtxoId) {
      wallet.removeUTXO(id)
      return utxoStore.deleteById(id)
    },
    deleteByIdWithReceipt(id: UtxoId, options) {
      const admission = utxoStore.deleteByIdWithReceipt(id, options)
      try {
        wallet.$patch(state =>
          projectOrdinaryScriptDelta(state, { added: [], removed: [id] }),
        )
      } catch {
        return { ...admission, projectionFailed: true }
      }
      return admission
    },
    put(outpoint: Utxo) {
      const added = utxoStore.putWithAdmission(outpoint)
      if (added) {
        wallet.$patch(state =>
          projectOrdinaryScriptDelta(state, { added: [added], removed: [] }),
        )
      }
    },
    freezeById(id: UtxoId) {
      return utxoStore.freezeById(id)
    },
    unfreezeById(id: UtxoId) {
      return utxoStore.unfreezeById(id)
    },
    getUtxoMap() {
      return utxoStore.getUtxoMap()
    },
    getSpendableUtxos(candidates) {
      return utxoStore.getSpendableUtxos(candidates)
    },
    claimForwardingInputs(ids, isCurrent, transactionId) {
      return utxoStore.claimForwardingInputs(ids, isCurrent, transactionId)
    },
    reservePaidSendInputs(operation, outputs, isCurrent) {
      return utxoStore.reservePaidSendInputs(operation, outputs, isCurrent)
    },
    releaseUnsubmittedPaidSendInputs(operation, ids, isCurrent) {
      return utxoStore.releaseUnsubmittedPaidSendInputs(
        operation,
        ids,
        isCurrent,
      )
    },
    utxosIter() {
      return utxoStore.utxosIter()
    },
    frozenUtxosIter() {
      return utxoStore.frozenUtxosIter()
    },
    clear() {
      return utxoStore.clear()
    },
  }

  return new Wallet(storageAdapter, { networkName })
}

export default boot(async ({ app }) => {
  const wallet = await getWalletClient()
  const indexerObservables = reactive({ connected: false })
  createAndBindNewIndexerClient({
    observables: indexerObservables,
    wallet,
  })
  const walletStore = useWalletStore()
  await walletStore.restored
  const profileStore = useProfileStore()
  await profileStore.restored

  const xPrivKey = walletStore.xPrivKey
  const status = reactive({
    loaded: false,
    setup: false,
  })
  app.config.globalProperties.$status = status
  // Check if setup was finished.
  // TODO: There should be a better way to do this.
  const profile = profileStore.profile
  status.setup = !!xPrivKey && !!profile.name && !walletStore.setupPending
  if (xPrivKey && status.setup) {
    void wallet.setXPrivKey(xPrivKey).catch(() => {
      console.error('Unable to initialize wallet')
    })
  }
  const { client: relayClient, observables: relayObservables } =
    await getRelayClient({
      relayUrl: defaultRelayUrl,
      wallet,
    })

  const relayStore = useRelayClientStore()
  await relayStore.restored
  let token = relayStore.token
  // The localhost token is a development authorization shortcut, not proof
  // that wallet/profile setup has completed. Only inject it automatically
  // for an already-configured identity. The setup wizard installs the same
  // token itself after generating a new wallet identity.
  if (status.setup && isLocalDevelopmentUrl(defaultRelayUrl)) {
    token = LOCAL_DEVELOPMENT_TOKEN
    relayStore.setToken(token)
  }
  if (status.setup && token) {
    relayClient.setToken(token)
  }

  const contactStore = useContactStore()
  await contactStore.restored

  const appearanceStore = useAppearanceStore()
  await appearanceStore.restored

  const forumStore = useForumStore()
  await forumStore.restored

  const chatStore = useChatStore()
  await chatStore.restored

  const topicStore = useTopicStore()
  await topicStore.restored

  app.config.globalProperties.$wallet = useWallet(wallet)
  app.config.globalProperties.$indexer = indexerObservables
  app.config.globalProperties.$relayClient = useRelayClient(relayClient)
  app.config.globalProperties.$relay = relayObservables
  app.config.globalProperties.$status = status
  if (status.setup && token) relayClient.schedulePaidSendRecovery()
})
