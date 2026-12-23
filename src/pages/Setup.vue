<template>
  <div>
    <q-header>
      <q-toolbar class="q-pl-sm">
        <q-btn
          class="q-px-sm"
          flat
          dense
          @click="$emit('toggleMyDrawerOpen')"
          icon="menu"
        />
        <q-toolbar-title class="h6">
          {{ $t('setup.welcome') }}
        </q-toolbar-title>
      </q-toolbar>
    </q-header>

    <q-page-container>
      <q-page class="q-ma-none q-pa-sm">
        <q-stepper
          v-model="step"
          ref="stepper"
          color="primary"
          contracted
          alternative-labels
        >
          <q-step
            :name="1"
            :title="$t('setup.eula')"
            icon="flaky"
            :done="step > 1"
          >
            <eula-step />
          </q-step>
          <q-step
            :name="2"
            :title="$t('setup.setupWallet')"
            icon="vpn_key"
            :done="step > 2"
          >
            <account-step v-model:account-data="accountData" />
          </q-step>
          <q-step
            :name="3"
            :title="$t('setup.deposit')"
            icon="attach_money"
            :done="step > 3"
          >
            <deposit-step />
          </q-step>
          <template #navigation>
            <q-stepper-navigation>
              <q-btn
                @click="next()"
                color="primary"
                :label="nextButtonLabel"
                :disable="!forwardEnabled"
              />
              <q-btn
                v-if="step > 1"
                color="primary"
                @click="previous()"
                :label="$t('setup.back')"
                :disable="walletCommitPending"
                class="q-ml-sm"
              />
            </q-stepper-navigation>
            <q-banner inline-actions class="text-white bg-red">
              {{ $t('setup.seedWarning') }}
            </q-banner>
          </template>
        </q-stepper>
      </q-page>
    </q-page-container>
  </div>
</template>

<script lang="ts">
import assert from 'assert'
import axios from 'axios'

import { defineComponent, inject } from 'vue'
import { QStepper } from 'quasar'

import { HDPrivateKey } from 'bitcore-lib-xec'
import { generateMnemonic } from 'bip39'

import { RegistryHandler } from '../cashweb/registry'
import { ReadOnlyRelayClient } from '../cashweb/relay'
import { legacyPaymentDisabledMessage } from '../cashweb/pop'
import {
  defaultRelayUrl,
  defaultAvatars,
  displayNetwork,
  registrys,
  networkName,
} from '../utils/constants'
import { errorNotify } from '../utils/notifications'
import {
  isLocalDevelopmentUrl,
  LOCAL_DEVELOPMENT_TOKEN,
} from '../utils/local-development'

import AccountStep from '../components/setup/AccountStep.vue'
import DepositStep from '../components/setup/DepositStep.vue'
import EulaStep from '../components/setup/EULAStep.vue'

import WalletGenWorker from 'worker-loader!../workers/xpriv_generate'
import { useRelayClientStore } from 'src/stores/relay-client'
import { useWalletStore } from 'src/stores/wallet'
import { resetChatHistory, useChatStore } from 'src/stores/chats'
import { useAppearanceStore } from 'src/stores/appearance'
import { useProfileStore } from 'src/stores/my-profile'
import { defaultRelayData, useContactStore } from 'src/stores/contacts'
import { commitSettings } from 'src/stores/settings-batch'
import { restoreProtectedPaidSendInputs } from 'src/adapters/desktop-paid-send'
import type { State as ProfileState } from 'src/stores/my-profile'
import { storeToRefs } from 'pinia'

export default defineComponent({
  components: {
    AccountStep,
    DepositStep,
    EulaStep,
  },
  setup() {
    const relayClient = useRelayClientStore()
    const chats = useChatStore()
    const wallet = useWalletStore()
    const { seedPhrase } = storeToRefs(wallet)
    const appearance = useAppearanceStore()
    const myProfile = useProfileStore()
    const contacts = useContactStore()
    const { updateInterval } = storeToRefs(contacts)
    const commit = inject(commitSettings)
    assert(commit, 'Settings persistence is unavailable')
    if (!wallet.seedPhrase) {
      wallet.setSeedPhrase(generateMnemonic())
    }

    return {
      darkMode: appearance.setDarkMode,
      updateInterval: updateInterval,
      seedPhrase: seedPhrase,
      beginWalletSetup: wallet.beginSetup,
      stageWalletSetup: wallet.stageSetup,
      persistWalletSetup: wallet.saveSettings,
      commitSetup(
        profile: ProfileState,
        interval: number,
        isCurrent: () => boolean,
      ) {
        return commit(
          () => [
            { store: chats, patch: () => resetChatHistory(chats.chats) },
            {
              store: relayClient,
              patch: () => ({ token: LOCAL_DEVELOPMENT_TOKEN }),
            },
            { store: myProfile, patch: () => profile },
            { store: contacts, patch: () => ({ updateInterval: interval }) },
            { store: wallet, patch: () => ({ setupPending: false }) },
          ],
          isCurrent,
        )
      },
    }
  },
  data() {
    const wallet = useWalletStore()
    const contacts = useContactStore()

    return {
      step: 1,
      walletSetupPending: false,
      walletCommitPending: false,
      walletSetupGeneration: Symbol(),
      cancelWalletDerivation: undefined as (() => void) | undefined,
      accountData: {
        name: '',
        valid: false,
        seed: wallet.seedPhrase,
      },
      relayData: defaultRelayData,
      relayUrl: defaultRelayUrl,
      avatar: '',
      settings: {
        networking: {
          updateInterval: contacts.updateInterval / 1_000,
        },
      },
    }
  },
  emits: ['setupCompleted', 'toggleMyDrawerOpen'],
  watch: {
    step: {
      handler() {
        this.walletSetupGeneration = Symbol()
        this.cancelWalletDerivation?.()
      },
      flush: 'sync',
    },
  },
  beforeRouteLeave() {
    return !this.walletCommitPending
  },
  beforeUnmount() {
    this.walletSetupGeneration = Symbol()
    this.cancelWalletDerivation?.()
  },
  methods: {
    selectRandomAvatar(isCurrent: () => boolean) {
      const avatarName =
        defaultAvatars[Math.floor(Math.random() * defaultAvatars.length)]
      const toDataURL = (callback: (dataURL: string) => void) => {
        const img = new Image()
        img.crossOrigin = 'Anonymous'
        img.onload = function () {
          const canvas = document.createElement('canvas')
          const ctx = canvas.getContext('2d')
          canvas.height = img.naturalHeight
          canvas.width = img.naturalWidth
          ctx?.drawImage(img, 0, 0)
          const dataURL = canvas.toDataURL()
          callback(dataURL)
        }
        img.src = require(`../assets/avatars/${avatarName}`)
      }
      toDataURL((dataUrl: string) => {
        if (isCurrent()) this.avatar = dataUrl
      })
    },
    async newWallet() {
      const seed = this.accountData.seed
      assert(seed, 'Missing seed phrase')
      const wallet = this.$wallet
      const binding = wallet.stampRestorationBinding
      const generation = this.walletSetupGeneration
      const route = this.$route
      const ownsDerivation = (expectedBinding = binding) =>
        this.step === 2 &&
        this.walletSetupGeneration === generation &&
        this.$route === route &&
        this.$wallet === wallet &&
        wallet.stampRestorationBinding === expectedBinding &&
        this.accountData.seed === seed
      const canceled = Symbol()
      const worker = new WalletGenWorker()
      const hideLoading = this.$q.loading.show({
        group: 'wallet-derivation',
        delay: 100,
        message: this.$t('setup.generatingWallet'),
      })
      try {
        const workerKey = await new Promise<unknown>((resolve, reject) => {
          this.cancelWalletDerivation = () => resolve(canceled)
          const fail = () => reject(new Error('Unable to derive wallet key'))
          worker.onerror = fail
          worker.onmessageerror = fail
          worker.onmessage = ({ data }) => {
            if (data?.status === 'ready') resolve(data.key)
            else fail()
          }
          worker.postMessage(seed)
        })
        if (workerKey === canceled || !ownsDerivation()) return false
        const xPrivKey = HDPrivateKey.fromObject(workerKey)
        this.walletCommitPending = true
        try {
          this.beginWalletSetup()
          await this.persistWalletSetup()
          if (!ownsDerivation()) return false
          const clearing = wallet.clearUtxos()
          const clearingBinding = wallet.stampRestorationBinding
          await clearing
          if (!ownsDerivation(clearingBinding)) return false
          this.stageWalletSetup(xPrivKey, seed)
          await this.persistWalletSetup()
          if (!ownsDerivation(clearingBinding)) return false
          void wallet.setXPrivKey(xPrivKey).catch(() => {
            console.error('Unable to initialize staged wallet')
          })
          return true
        } finally {
          this.walletCommitPending = false
        }
      } finally {
        this.cancelWalletDerivation = undefined
        worker.terminate()
        hideLoading()
      }
    },
    async setupRelayData(isCurrent: () => boolean) {
      const wallet = this.$wallet
      const binding = wallet.stampRestorationBinding
      const ownsLookup = () =>
        isCurrent() &&
        this.$wallet === wallet &&
        wallet.stampRestorationBinding === binding
      const idAddress = wallet.myAddress?.toCashAddress()
      assert(idAddress, 'Wallet address is unavailable during setup')
      const ksHandler = new RegistryHandler({
        wallet,
        registrys,
        networkName,
      })
      const loading = this.$q.loading.show({
        group: 'setup-relay-profile',
        delay: 100,
        message: this.$t('setup.searchingExistingMetaData'),
      })
      try {
        let relayUrl = defaultRelayUrl
        try {
          relayUrl = (await ksHandler.getRelayUrl(idAddress)) ?? defaultRelayUrl
        } catch (error) {
          if (!ownsLookup()) return false
          if (!axios.isAxiosError(error) || error.response?.status !== 404) {
            throw new Error(this.$t('setup.errorContactRegistry'))
          }
        }
        if (!ownsLookup()) return false

        loading({ message: this.$t('setup.searchingRelay') })
        const relay = new ReadOnlyRelayClient(
          relayUrl,
          networkName,
          displayNetwork,
        )
        let relayData
        try {
          relayData = await relay.getRelayData(idAddress)
        } catch (error) {
          if (!ownsLookup()) return false
          if (!axios.isAxiosError(error) || !error.response) {
            throw new Error(this.$t('setup.networkErrorRelayDied'))
          }
          if (error.response.status !== 404) {
            throw new Error(this.$t('setup.networkErrorRelayUnexpected'))
          }
          relayData = {
            ...defaultRelayData,
            profile: {
              ...defaultRelayData.profile,
              name: this.accountData.name || 'Finney User',
              avatar: this.avatar,
            },
          }
        }
        if (!ownsLookup()) return false
        this.relayUrl = relayUrl
        this.relayData = relayData
        return true
      } finally {
        loading()
      }
    },
    async setupSettings() {
      if (this.walletSetupPending || this.step !== 3) return false

      const wallet = this.$wallet
      const binding = wallet.stampRestorationBinding
      const identity = wallet.identityPrivKey
      const relay = this.$relayClient
      const token = relay.token
      const relayUrl = this.relayUrl
      const route = this.$route
      const generation = this.walletSetupGeneration
      const profile = {
        profile: { ...this.relayData.profile },
        inbox: { ...this.relayData.inbox },
      }
      const interval = this.settings.networking.updateInterval * 1_000
      const isCurrent = () =>
        this.step === 3 &&
        this.walletSetupGeneration === generation &&
        this.$route === route &&
        this.$wallet === wallet &&
        wallet.stampRestorationBinding === binding &&
        wallet.identityPrivKey === identity &&
        this.$relayClient === relay &&
        this.relayUrl === relayUrl &&
        relay.url === relayUrl
      const ownsRequest = () => isCurrent() && relay.token === token

      if (
        !isLocalDevelopmentUrl(relayUrl) ||
        !registrys.every(isLocalDevelopmentUrl)
      ) {
        throw new Error(legacyPaymentDisabledMessage)
      }
      if (!identity || relay.url !== relayUrl || !LOCAL_DEVELOPMENT_TOKEN) {
        throw new Error(this.$t('setup.networkErrorRelayUnexpected'))
      }

      this.walletSetupPending = true
      const loading = this.$q.loading.show({
        group: 'setup-finalization',
        delay: 100,
        message: this.$t('setup.uploadingMetaData'),
      })
      try {
        if (window.paidSendRecords) {
          await restoreProtectedPaidSendInputs(
            window.paidSendRecords,
            wallet,
            networkName,
            relayUrl,
          )
          if (!ownsRequest()) return false
        }
        const registry = new RegistryHandler({ wallet, networkName, registrys })
        try {
          await registry.updateKeyMetadata(relayUrl, identity)
        } catch {
          if (!ownsRequest()) return false
          throw new Error(this.$t('setup.errorContactRegistry'))
        }
        if (!ownsRequest()) return false

        loading({ message: this.$t('setup.openingInbox') })
        try {
          await relay.updateProfile(
            identity,
            profile.profile,
            profile.inbox.acceptancePrice,
            'local-development',
          )
        } catch (error) {
          if (!ownsRequest()) return false
          const tooLarge =
            axios.isAxiosError(error) && error.response?.status === 413
          throw new Error(
            this.$t(
              tooLarge
                ? 'setup.profileImageLargeError'
                : 'setup.networkErrorRelayUnexpected',
            ),
          )
        }
        if (!ownsRequest()) return false

        this.walletCommitPending = true
        try {
          try {
            if (!(await this.commitSetup(profile, interval, ownsRequest))) {
              return false
            }
          } catch {
            throw new Error('Unable to save setup settings')
          }
          if (!ownsRequest()) return false
          relay.setToken(LOCAL_DEVELOPMENT_TOKEN)
          this.$emit('setupCompleted')
        } finally {
          this.walletCommitPending = false
        }
        if (isCurrent()) await this.$router.push('/')
        return true
      } finally {
        this.walletSetupPending = false
        loading()
      }
    },

    next() {
      const stepper = this.$refs.stepper as QStepper

      switch (this.step) {
        case 1:
          stepper.next()
          break
        case 2: {
          if (this.walletSetupPending) break
          this.walletSetupPending = true
          const generation = this.walletSetupGeneration
          const route = this.$route
          const isCurrent = () =>
            this.step === 2 &&
            this.walletSetupGeneration === generation &&
            this.$route === route
          Promise.resolve()
            .then(async () => {
              if (!isCurrent()) return
              this.selectRandomAvatar(isCurrent)
              if (!(await this.newWallet()) || !isCurrent()) return
              if ((await this.setupRelayData(isCurrent)) && isCurrent())
                stepper.next()
            })
            .catch(err => {
              if (isCurrent()) errorNotify(err)
            })
            .finally(() => {
              this.walletSetupPending = false
            })
          break
        }
        case 3:
          void this.setupSettings().catch(error => errorNotify(error))
          break
      }
    },
    previous() {
      if (this.walletCommitPending) return
      const stepper = this.$refs.stepper as QStepper
      stepper.previous()
    },
  },
  computed: {
    forwardEnabled() {
      switch (this.step) {
        case 2:
          return !this.walletSetupPending && this.isWalletValid
        case 3:
          // The testnet inbox and registry run locally. Finishing setup can
          // persist the derived identity while its first chain sync is pending.
          return (
            !this.walletSetupPending &&
            this.isRelayValid &&
            (this.$indexer.connected ||
              (networkName === 'testnet' &&
                this.isWalletValid &&
                !!this.$wallet.identityPrivKey &&
                !!this.$wallet.displayAddress?.startsWith('ectest:')))
          )
        default:
          return true
      }
    },
    isWalletValid(): boolean {
      return this.accountData.valid
    },
    isRelayValid(): boolean {
      return !!(
        this.relayData.profile.name &&
        this.relayData.profile.avatar &&
        this.relayData.inbox.acceptancePrice
      )
    },
    nextButtonLabel(): string {
      switch (this.step) {
        case 1:
          return this.$t('agree')
        case 2:
          return this.$t('setup.accountSetupNext')
        case 3:
          return this.$t('setup.depositStepNext')
        default:
          return 'Unknown'
      }
    },
  },
})
</script>

function useApperanceStore() { throw new Error('Function not implemented.') }
function useApperanceStore() { throw new Error('Function not implemented.') }
