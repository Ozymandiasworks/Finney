<template>
  <q-btn
    v-if="testnet"
    flat
    :loading="loading"
    :label="$t('profileDialog.shareContact')"
    @click="openContact"
  />
  <q-dialog v-model="open" @hide="contact = null">
    <q-card v-if="contact?.isCurrent()" style="max-width: 96vw">
      <q-card-section>
        <div class="text-h6">{{ $t('profileDialog.publicContact') }}</div>
        <div>{{ contact.name }}</div>
        <div class="text-caption" style="overflow-wrap: anywhere">
          {{ contact.address }}
        </div>
      </q-card-section>
      <q-card-section class="text-center">
        <qrcode-vue
          v-if="contact.qrText"
          :value="contact.qrText"
          :size="360"
          :margin="4"
          level="M"
          render-as="svg"
          style="max-width: 100%; height: auto"
        />
        <span v-else>{{ $t('profileDialog.contactFileOnly') }}</span>
      </q-card-section>
      <q-card-actions align="right">
        <q-btn
          flat
          :label="$t('profileDialog.saveContact')"
          @click="saveContact"
        />
        <q-btn flat v-close-popup :label="$t('close')" />
      </q-card-actions>
    </q-card>
  </q-dialog>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
import { exportFile } from 'quasar'
import QrcodeVue from 'qrcode.vue'
import { Buffer } from 'buffer'
import { RegistryHandler } from '../cashweb/registry'
import { Profile } from '../cashweb/relay/relay_pb'
import { PriceFilter } from '../cashweb/relay/filters_pb'
import { networkName, registrys } from '../utils/constants'
import { errorNotify } from '../utils/notifications'

export default defineComponent({
  components: { QrcodeVue },
  data() {
    return {
      testnet: networkName === 'testnet',
      loading: false,
      open: false,
      active: true,
      contact: null as null | {
        name: string
        address: string
        text: string
        qrText: string
        isCurrent: () => boolean
      },
    }
  },
  beforeUnmount() {
    this.active = false
  },
  methods: {
    async openContact() {
      if (!this.testnet || this.loading) return
      const wallet = this.$wallet
      const relay = this.$relayClient
      const identity = wallet.identityPrivKey
      const address = wallet.myAddress?.toCashAddress()
      if (!address) return
      const isCurrent = () =>
        this.active &&
        this.$wallet === wallet &&
        this.$relayClient === relay &&
        wallet.identityPrivKey === identity &&
        wallet.myAddress?.toCashAddress() === address
      this.loading = true
      try {
        const directory = new RegistryHandler({ registrys, networkName })
        const [registry, profile] = await Promise.all([
          directory.fetchMetadata(directory.chooseServer(), address),
          relay.getSignedProfile(address),
        ])
        if (!isCurrent()) return
        if (!registry || !directory.decodeRelayUrl(address, registry))
          throw Error('Missing signed relay address')
        const { name } = relay.decodeRelayData(address, profile).profile
        const encode = (bytes: Uint8Array) => {
          if (bytes.length > 2 * 1024 * 1024)
            throw Error('Contact record too large')
          return Buffer.from(bytes).toString('base64')
        }
        const publicContact = {
          format: 'finney-public-contact-v1',
          address,
          registry: encode(registry.serializeBinary()),
          profile: encode(profile.serializeBinary()),
        }
        const text = JSON.stringify(publicContact)
        let qrText = text.length <= 2000 ? text : ''
        if (!qrText && identity) {
          // Keep the full published record for the file. A compact card carries
          // the same signed identity, relay address and pricing terms.
          const entries = Profile.deserializeBinary(
            profile.getPayload_asU8(),
          ).getEntriesList()
          const filters = entries.filter(
            entry => entry.getKind() === 'price-filter',
          )
          if (
            filters.length === 1 &&
            entries.every(entry =>
              ['vcard', 'avatar', 'price-filter'].includes(entry.getKind()),
            )
          ) {
            try {
              const compact = relay.messageConstructor.constructProfileMetadata(
                { name },
                PriceFilter.deserializeBinary(filters[0].getBody_asU8()),
                identity,
              )
              relay.decodeRelayData(address, compact)
              const card = JSON.stringify({
                ...publicContact,
                profile: encode(compact.serializeBinary()),
              })
              if (card.length <= 2000) qrText = card
            } catch {
              // The original verified file is still available.
            }
          }
        }
        this.contact = { name, address, text, qrText, isCurrent }
        this.open = true
      } catch {
        if (isCurrent())
          errorNotify(new Error(this.$t('profileDialog.shareFailed')))
      } finally {
        this.loading = false
      }
    },
    saveContact() {
      if (!this.contact?.isCurrent()) return
      const file =
        this.contact.address.slice('ectest:'.length) + '.finney-contact.json'
      if (exportFile(file, this.contact.text, 'application/json') !== true) {
        errorNotify(new Error(this.$t('profileDialog.saveFailed')))
      }
    },
  },
})
</script>
