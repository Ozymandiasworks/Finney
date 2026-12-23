<template>
  <q-btn
    v-show="false"
    @click="promptNotificationPermission"
    ref="buttonNotification"
  />
  <q-dialog v-model="contactBookOpen">
    <contact-book-dialog :contact-click="contactClicked" />
  </q-dialog>

  <router-view @setupCompleted="setupConnections" />
</template>

<script lang="ts">
import { defineComponent, ref, watch } from 'vue'
import { QBtn } from 'quasar'
import { storeToRefs } from 'pinia'
import { useRouter } from 'vue-router'
import axios from 'axios'

import { defaultContacts, registrys, networkName } from 'src/utils/constants'
import { RegistryHandler } from 'src/cashweb/registry'
import { errorNotify } from 'src/utils/notifications'
import { useRelayClientStore } from 'src/stores/relay-client'
import { useAppearanceStore } from 'src/stores/appearance'
import { useProfileStore } from 'src/stores/my-profile'
import { useContactStore } from 'src/stores/contacts'
import { useChatStore } from 'src/stores/chats'
import { useWalletStore } from 'src/stores/wallet'
import { watchPairedBalance } from 'src/stores/paired-balance'
import { mountWalletTerminal } from 'src/terminal/wallet-terminal'
import { openChat } from 'src/utils/routes'

import ContactBookDialog from 'src/components/dialogs/ContactBookDialog.vue'
import { useWallet } from './utils/clients'

export default defineComponent({
  components: {
    ContactBookDialog,
  },
  setup() {
    // Setup chats, contacts, etc.
    const chatStore = useChatStore()
    const relayClient = useRelayClientStore()
    const contacts = useContactStore()
    const appearanceStore = useAppearanceStore()
    const { darkMode } = storeToRefs(appearanceStore)
    const myProfile = useProfileStore()
    const walletStore = useWalletStore()
    const { setupPending: walletSetupPending } = storeToRefs(walletStore)

    const {
      getLastReceived: lastReceived,
      totalUnread,
      activeChatAddr,
    } = storeToRefs(chatStore)

    const router = useRouter()

    watch(activeChatAddr, newAddress => {
      // Only route to chat if address defined
      // e.g. do *not* route when navigating to Forum
      if (!newAddress) {
        return
      }
      openChat(router, newAddress)
    })

    const contactClicked = (newAddress: string) => {
      openChat(router, newAddress)
    }
    const contactBookOpen = ref(false)

    return {
      addDefaultContact: contacts.addDefaultContact,
      refreshContacts: contacts.refreshContacts,
      // FIXME: Some kind of race condition here where if this is computed,
      // it won't be set yet by the time the setupConnections function is called
      // after signing up or logging in.
      relayToken: () => relayClient.token,
      walletSetupPending,
      contactClicked,
      darkMode,
      lastReceived,
      totalUnread,
      getRelayData: myProfile,
      buttonNotification: ref<QBtn | null>(null),
      shortcutKeyListener(e: KeyboardEvent) {
        if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
          contactBookOpen.value = !contactBookOpen.value
        }
      },
      contactBookOpen,
    }
  },
  data() {
    return {
      stopPairedBalance: undefined as undefined | (() => void),
      stopWalletTerminal: undefined as undefined | (() => void),
      relayConnection: null as {
        isCurrent: () => boolean
        close: () => void
      } | null,
      notificationPermission:
        typeof Notification !== 'undefined' ? Notification.permission : null,
    }
  },
  watch: {
    walletSetupPending: {
      handler(pending: boolean) {
        if (!pending) return
        this.relayConnection?.close()
        this.$status.setup = false
        this.$status.loaded = false
      },
      flush: 'sync',
    },
  },
  methods: {
    promptNotificationPermission() {
      if (typeof Notification === 'undefined') {
        return
      }
      try {
        Notification.requestPermission().then(
          () => (this.notificationPermission = Notification.permission),
        )
      } catch (error) {
        // Safari doesn't return a promise for requestPermissions and it
        // throws a TypeError. It takes a callback as the first argument
        // instead.
        if (error instanceof TypeError) {
          Notification.requestPermission(() => {
            this.notificationPermission = Notification.permission
          })
        } else {
          throw error
        }
      }
    },
    setupConnections() {
      // A relay token is not sufficient to consider Finney configured. The
      // localhost development relay can provide a token before a new wallet
      // identity exists, so never start messaging until the identity address
      // has actually been generated/restored.
      const wallet = useWallet()
      const myAddress = wallet.myAddress
      const identity = wallet.identityPrivKey
      if (this.walletSetupPending || !myAddress || !identity) {
        this.relayConnection?.close()
        this.$status.setup = false
        this.$status.loaded = false
        this.$q.loading.hide()
        return
      }

      if (!this.relayToken()) {
        this.relayConnection?.close()
        return
      }
      if (this.relayConnection?.isCurrent()) return
      this.relayConnection?.close()

      const relay = this.$relayClient
      const relayUrl = relay.url
      const relayToken = relay.token
      const walletOwner = wallet.stampRestorationBinding
      let disposeSocket: (() => void) | undefined
      let stopLoading: (() => void) | undefined
      let retryTimer: ReturnType<typeof setTimeout> | undefined
      const isCurrent = (): boolean =>
        this.relayConnection?.close === close &&
        !this.walletSetupPending &&
        this.$relayClient === relay &&
        relay.url === relayUrl &&
        relay.token === relayToken &&
        this.$wallet === wallet &&
        wallet.identityPrivKey === identity &&
        wallet.stampRestorationBinding === walletOwner
      const hideHistoryLoading = () => {
        stopLoading?.()
        stopLoading = undefined
      }
      const close = () => {
        if (this.relayConnection?.close !== close) return
        this.relayConnection = null
        if (retryTimer !== undefined) clearTimeout(retryTimer)
        hideHistoryLoading()
        try {
          disposeSocket?.()
        } catch {
          console.error('Unable to close the relay connection')
        }
      }
      this.relayConnection = { isCurrent, close }
      this.$status.setup = true
      this.$status.loaded = false

      console.log('Loading')
      // Setup everything at once. These are independent processes.
      try {
        disposeSocket = relay.setUpWebsocket(myAddress)
      } catch {
        console.error('Unable to open relay connection')
      }

      // Add default contacts
      for (const defaultContact of defaultContacts) {
        this.addDefaultContact(defaultContact)
      }
      this.$nextTick(() => {
        if (!isCurrent()) return
        return this.refreshContacts().catch(() =>
          console.error('Unable to refresh contacts'),
        )
      })

      // Message history is a relay operation. Do not gate the whole GUI on
      // Chronik's WebSocket connection: Tor can delay that socket even while
      // the local relay and Chronik HTTP API are otherwise usable.
      const t0 = performance.now()
      let messageLoadAttempts = 0
      const refreshMessages = () => {
        if (!isCurrent()) return
        messageLoadAttempts += 1
        const loadingMessage =
          messageLoadAttempts === 1
            ? 'Loading messages'
            : 'Connecting to local relay…'
        stopLoading = this.$q.loading.show({
          group: 'initial-relay-history',
          message: loadingMessage,
        })
        void relay
          .refresh()
          .then(() => {
            if (!isCurrent()) return
            const t1 = performance.now()
            console.log(`Loading messages took ${t1 - t0}ms`)
            this.$status.loaded = true
            hideHistoryLoading()
          })
          .catch(() => {
            if (!isCurrent()) return
            console.error('Unable to load messages from relay')
            if (messageLoadAttempts < 10) {
              retryTimer = setTimeout(() => {
                retryTimer = undefined
                refreshMessages()
              }, 500)
              return
            }
            hideHistoryLoading()
            errorNotify(
              new Error(
                'Unable to load messages from the local Finney relay. Check the local-services window.',
              ),
            )
          })
      }
      refreshMessages()

      const handler = new RegistryHandler({
        wallet: wallet,
        registrys: registrys,
        networkName,
      })
      // Update registry data if it doesn't exist.
      void handler.getRelayUrl(myAddress.toCashAddress()).catch(async err => {
        if (!isCurrent()) return
        if (!axios.isAxiosError(err) || err.response?.status !== 404) {
          console.error('Unable to read relay locator')
          return
        }
        try {
          await handler.updateKeyMetadata(relayUrl, identity)
        } catch {
          console.error('Unable to update relay locator')
        }
      })

      // Update profile if it doesn't exist.
      void relay.getRelayData(myAddress).catch(async err => {
        if (!isCurrent()) return
        if (!axios.isAxiosError(err) || err.response?.status !== 404) {
          console.error('Unable to read relay profile')
          return
        }
        const relayData = this.getRelayData

        try {
          await relay.updateProfile(
            identity,
            relayData.profile,
            relayData.inbox.acceptancePrice,
          )
        } catch (error) {
          if (!isCurrent()) return
          console.error('Unable to update relay profile')
          if (axios.isAxiosError(error) && error.response?.status === 413) {
            errorNotify(new Error(this.$t('profileDialog.avatarTooLarge')))
            hideHistoryLoading()
            return
          }
          // A paired offline wallet can read its inbox without republishing
          // its public profile. Keep that optional failure in the log.
          if (window.offlineReceiptOwner !== myAddress.toCashAddress()) {
            errorNotify(new Error(this.$t('profileDialog.unableContactRelay')))
          }
        }
      })
    },
  },
  created() {
    this.$q.dark.set(this.darkMode)
    this.setupConnections()
  },
  updated() {
    // Ask browser for notification permissions after any DOM update
    switch (this.notificationPermission) {
      case 'denied':
      case 'granted':
        break
      default:
        this.buttonNotification?.click()
    }
  },
  beforeUnmount() {
    this.stopPairedBalance?.()
    this.stopWalletTerminal?.()
    this.relayConnection?.close()
    document.removeEventListener('keydown', this.shortcutKeyListener)
  },
  mounted() {
    if (networkName === 'testnet')
      this.stopPairedBalance = watchPairedBalance(() =>
        this.$status.setup &&
        !this.$indexer.connected &&
        !this.walletSetupPending
          ? this.$wallet.displayAddress
          : undefined,
      )
    if (networkName === 'testnet' && process.env.MODE === 'electron')
      this.stopWalletTerminal = mountWalletTerminal(this.$.appContext.app)
    document.addEventListener('keydown', this.shortcutKeyListener)
  },
})
</script>
