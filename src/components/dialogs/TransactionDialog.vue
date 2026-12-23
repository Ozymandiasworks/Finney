<template>
  <q-card
    class="q-px-sm q-pb-md dialog-medium"
    :style="deliveryCode ? { width: 'min(640px, 94vw)' } : undefined"
  >
    <q-card-section v-if="!deliveryCode">
      <div class="text-h6">
        {{ title }}
      </div>
    </q-card-section>
    <q-card-section v-if="!deliveryCode">
      <q-tabs v-model="tab" class="text-primary">
        <q-tab v-for="n in outpoints.length" :key="n" :name="n" :label="n" />
      </q-tabs>
      <q-tab-panels v-model="tab" animated>
        <q-tab-panel
          v-for="(outpoint, idx) in outpoints"
          :key="outpoint.txId"
          :name="idx + 1"
        >
          <q-item-section class="q-py-lg">
            <span class="text-bold">
              {{ $t('transactionDialog.txId') }}
            </span>
            <q-item-label data-finney-transaction-id>
              <span v-if="testnet">{{ outpoint.txId }}</span>
              <a v-else :href="`https://explorer.e.cash/tx/${outpoint.txId}`">{{
                outpoint.txId
              }}</a>
            </q-item-label>
            <span class="text-bold">
              {{ $t('transactionDialog.txType') }}
            </span>
            <q-item-label>{{ outpoint.type }}</q-item-label>
            <template v-if="outpoint.address">
              <span class="text-bold">
                {{ $t('transactionDialog.txAddress') }}
              </span>
              {{ extractAddress(outpoint.address) }}
            </template>
            <span class="text-bold">
              {{ $t('transactionDialog.txAmount') }}
            </span>
            {{ outpoint.satoshis }}
          </q-item-section>
        </q-tab-panel>
      </q-tab-panels>
    </q-card-section>

    <q-card-section v-if="testnet && paidMessage" class="text-center">
      <q-btn
        v-if="!deliveryCode && !deliveryNotice"
        flat
        :loading="loading"
        :label="$t('transactionDialog.showDeliveryCode')"
        @click="showDeliveryCode"
      />
      <div v-if="deliveryNotice" role="status">{{ deliveryNotice }}</div>
      <div v-if="deliveryCode" data-finney-delivery-code>
        <div>{{ $t('transactionDialog.encryptedDeliveryCode') }}</div>
        <wallet-transfer-code :value="deliveryCode" />
      </div>
    </q-card-section>
    <q-card-actions align="right">
      <q-btn flat :label="$t('close')" color="primary" v-close-popup />
    </q-card-actions>
  </q-card>
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { toDisplayAddress } from 'src/utils/address'
import { Utxo } from 'src/cashweb/types/utxo'
import WalletTransferCode from '../chat/WalletTransferCode.vue'
import { Buffer } from 'buffer'
import { networkName } from 'src/utils/constants'

export default defineComponent({
  components: { WalletTransferCode },
  props: {
    paidMessage: {
      type: Object as PropType<{ digest: string; recipient: string }>,
      default: undefined,
    },
    title: {
      type: String,
      default: () => '',
    },
    outpoints: {
      type: Object as PropType<Array<Utxo>>,
      default: () => [] as Utxo[],
    },
  },
  data() {
    return {
      tab: 1,
      testnet: networkName === 'testnet',
      loading: false,
      deliveryCode: '',
      deliveryNotice: '',
    }
  },
  methods: {
    async showDeliveryCode() {
      const selected = this.paidMessage
      if (!selected || !this.testnet || this.loading) return
      this.loading = true
      try {
        const packet = await this.$relayClient.readReviewedMessage(
          selected.digest,
          selected.recipient,
        )
        if (!packet) {
          this.deliveryNotice = this.$t('transactionDialog.deliveryUnavailable')
          return
        }
        const text = JSON.stringify({
          format: 'finney-paid-message-v1',
          txid: packet.txid,
          envelope: Buffer.from(packet.envelope).toString('base64'),
        })
        if (text.length > 2000) {
          this.deliveryNotice = this.$t('transactionDialog.deliveryTooLong')
          return
        }
        this.deliveryCode = text
      } catch {
        this.deliveryNotice = this.$t('transactionDialog.deliveryUnavailable')
      } finally {
        this.loading = false
      }
    },
  },
  setup() {
    return {
      extractAddress(outpointAddress: string) {
        return toDisplayAddress(outpointAddress)
      },
    }
  },
})
</script>
