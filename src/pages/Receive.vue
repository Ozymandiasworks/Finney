<template>
  <q-page-container>
    <q-page class="finney-terminal-surface receive-page q-pa-md">
      <q-card flat bordered class="receive-panel">
        <q-card-section>
          <h1>{{ $t('receiveBitcoinDialog.receive') }}</h1>
          <p v-if="receivingAddress" class="network-label">
            {{
              $t(
                testnet
                  ? 'receiveBitcoinDialog.testnet'
                  : 'receiveBitcoinDialog.mainnet',
              )
            }}
          </p>
        </q-card-section>
        <q-card-section v-if="receivingAddress" class="receive-address">
          <qrcode-vue
            class="receive-qr"
            :value="receivingAddress"
            :size="216"
            :margin="4"
            level="H"
            aria-hidden="true"
          />
          <label for="finney-receive-address">{{
            $t('receiveBitcoinDialog.address')
          }}</label>
          <textarea
            id="finney-receive-address"
            :value="receivingAddress"
            rows="2"
            readonly
            spellcheck="false"
          />
          <q-btn
            outline
            no-caps
            icon="content_copy"
            :label="$t('receiveBitcoinDialog.copy')"
            @click="copyAddress"
          />
        </q-card-section>
        <q-card-section v-else role="alert">
          {{ $t('receiveBitcoinDialog.unavailable') }}
        </q-card-section>
        <q-card-section v-if="receivingAddress" class="balance-section">
          <template v-if="paired">
            <div>
              {{
                $t('receiveBitcoinDialog.pairedFunds', {
                  height: paired.tipHeight,
                })
              }}
            </div>
            <strong class="text-subtitle1" data-finney-paired-unspent
              >{{ paired.amount }} test XEC</strong
            >
            <div>
              {{
                $t('receiveBitcoinDialog.pairedCoverage', {
                  count: paired.count,
                  transfers: paired.transfers,
                  time: paired.observedAt,
                })
              }}
            </div>
            <div>
              {{
                $t('receiveBitcoinDialog.pairedBreakdown', {
                  receiving: paired.receiving,
                  change: paired.change,
                  stamps: paired.stamps,
                })
              }}
            </div>
            <div>{{ $t('receiveBitcoinDialog.offlineSpendable') }}</div>
          </template>
          <div v-else-if="pairedUnavailable" role="status">
            {{ $t('receiveBitcoinDialog.pairedUnavailable') }}
          </div>
          <template v-else>
            <div>{{ $t('receiveBitcoinDialog.walletStatus') }}</div>
            <strong class="text-subtitle1">{{ formattedBalance }}</strong>
            <div
              v-if="!$indexer.connected"
              class="network-label"
              data-finney-balance-status
            >
              {{ $t('receiveBitcoinDialog.savedBalance') }}
            </div>
          </template>
        </q-card-section>
        <q-card-section v-if="receivingAddress?.startsWith('ectest:')">
          <q-file
            v-model="fundingFile"
            outlined
            clearable
            accept=".json,application/json"
            :label="$t('receiveBitcoinDialog.fundingFile')"
          />
          <p v-if="fundingError" role="alert" class="text-negative q-mt-sm">
            {{ $t('receiveBitcoinDialog.fundingError') }}
          </p>
          <div
            v-if="funding && funding.address === receivingAddress"
            role="status"
            class="q-mt-sm"
          >
            <div>{{ $t('receiveBitcoinDialog.addressFunds') }}</div>
            <strong>{{ funding.testXec }} test XEC</strong>
            <div>
              {{
                $t('receiveBitcoinDialog.fundingContext', {
                  count: funding.count,
                  height: funding.tipHeight,
                  time: funding.observedAt,
                })
              }}
            </div>
            <div>{{ $t('receiveBitcoinDialog.fundingFreshness') }}</div>
          </div>
        </q-card-section>
        <q-card-actions align="right">
          <q-btn :label="$t('close')" flat no-caps @click="close" />
        </q-card-actions>
      </q-card>
    </q-page>
  </q-page-container>
</template>

<script lang="ts">
import { defineComponent, computed } from 'vue'

import QrcodeVue from 'qrcode.vue'
import { networkName } from '../utils/constants'
import { formatBalance } from '../utils/formatting'
import { copyToClipboard } from 'quasar'
import { useWalletStore } from 'src/stores/wallet'
import { reviewFunding, maxSnapshotBytes } from '../utils/testnet-funding'
import { pairedWalletRecord } from '../utils/paired-wallet'
import { usePairedBalance } from '../stores/paired-balance'

export default defineComponent({
  setup() {
    const wallet = useWalletStore()
    return {
      balanceStore: usePairedBalance(),
      testnet: networkName === 'testnet',
      setupPending: computed(() => wallet.setupPending),
      formattedBalance: computed(() => {
        return formatBalance(wallet.balance)
      }),
    }
  },
  components: {
    QrcodeVue,
  },
  data() {
    return {
      fundingFile: null as File | null,
      funding: null as null | {
        address: string
        testXec: string
        count: number
        tipHeight: number
        observedAt: string
      },
      fundingError: false,
      fundingRequest: 0,
      fundingTimer: undefined as number | undefined,
      verifiedFundingText: null as string | null,
    }
  },
  watch: {
    receivingAddress: {
      immediate: true,
      handler() {
        if (this.fundingFile) this.fundingFile = null
        else void this.refreshFunding()
      },
    },
    fundingFile() {
      void this.refreshFunding()
    },
  },
  beforeUnmount() {
    window.clearTimeout(this.fundingTimer)
    this.fundingRequest += 1
  },
  methods: {
    async refreshFunding(poll = false) {
      window.clearTimeout(this.fundingTimer)
      const request = ++this.fundingRequest
      const file = this.fundingFile
      if (!poll) {
        this.funding = null
        this.fundingError = false
        this.verifiedFundingText = null
      }
      const owner = this.receivingAddress
      if (!owner?.startsWith('ectest:')) return
      const current = () =>
        this.fundingRequest === request &&
        this.fundingFile === file &&
        this.receivingAddress === owner
      try {
        if (file && file.size > maxSnapshotBytes)
          throw Error('File exceeds review limit')
        const text = file
          ? await file.text()
          : await pairedWalletRecord('funding', owner)
        if (!current()) return
        if (text !== this.verifiedFundingText) {
          this.funding =
            text === null ? null : reviewFunding(JSON.parse(text), owner)
          this.verifiedFundingText = text
        }
        this.fundingError = false
      } catch {
        if (current()) {
          this.funding = null
          this.verifiedFundingText = null
          this.fundingError = true
        }
      } finally {
        if (!file && current())
          this.fundingTimer = window.setTimeout(
            () => void this.refreshFunding(true),
            5000,
          )
      }
    },
    async copyAddress() {
      const address = this.receivingAddress
      if (!address || address !== this.$wallet.displayAddress) return
      try {
        await copyToClipboard(address)
        if (address === this.receivingAddress)
          this.$q.notify({
            message: this.$t('receiveBitcoinDialog.addressCopied'),
          })
      } catch {
        if (address === this.receivingAddress)
          this.$q.notify({
            message: this.$t('receiveBitcoinDialog.copyFailed'),
            type: 'negative',
          })
      }
    },
    close() {
      window.history.length > 1 ? this.$router.go(-1) : this.$router.push('/')
    },
  },
  computed: {
    paired() {
      const record = this.balanceStore.observation
      return !this.$indexer.connected && record?.owner === this.receivingAddress
        ? record
        : null
    },
    pairedUnavailable(): boolean {
      return (
        !this.$indexer.connected &&
        this.balanceStore.unavailableFor === this.receivingAddress
      )
    },
    receivingAddress(): string | undefined {
      if (this.setupPending || !this.$status.setup) return undefined
      const address = this.$wallet.displayAddress
      if (address?.startsWith(this.testnet ? 'ectest:' : 'ecash:'))
        return address
      return undefined
    },
  },
})
</script>

<style scoped>
.receive-page {
  background: var(--bg);
}
.receive-panel {
  max-width: 36rem;
  margin: 0 auto;
  background: var(--surface);
  color: var(--green);
  border-color: var(--line);
}
h1 {
  font: inherit;
  font-size: 1.5rem;
  font-weight: 600;
  margin: 0;
}
.network-label {
  color: var(--muted);
  margin: 0;
}
.receive-address {
  display: grid;
  gap: 0.75rem;
  justify-items: start;
}
.receive-qr {
  justify-self: center;
  max-width: 100%;
  height: auto !important;
}
textarea {
  width: 100%;
  resize: none;
  padding: 0.5rem;
  font: 1rem/1.5 Consolas, 'Liberation Mono', monospace;
  color: inherit;
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: 3px;
}
textarea:focus-visible,
button:focus-visible {
  outline: 2px solid var(--bright);
  outline-offset: 2px;
}
.balance-section {
  border-block: 1px solid var(--line);
}
@media (max-width: 420px) {
  textarea {
    field-sizing: content;
    min-height: calc(4.5rem + 1rem + 2px);
  }
}
@media print {
  .receive-panel {
    display: none !important;
  }
}
</style>
