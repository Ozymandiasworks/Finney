<template>
  <q-page-container>
    <q-page class="q-ma-none q-pa-sm">
      <q-card>
        <q-card-section>
          <div class="text-h6">{{ $t('newContactDialog.newContact') }}</div>
        </q-card-section>
        <q-card-section>
          <q-input
            class="text-bold text-h6"
            :model-value="address"
            @update:model-value="lookupAddress(String($event ?? ''))"
            filled
            dense
            :placeholder="$t('newContactDialog.enterBitcoinCashAddress')"
            ref="addressRef"
            :aria-busy="loading"
            @keydown.enter.prevent="addContact()"
          />
          <template v-if="testnet">
            <q-btn
              flat
              no-caps
              class="q-mt-sm"
              :label="$t('newContactDialog.openFile')"
              :disable="scanBusy || pairBusy"
              @click="fileInput?.click()"
            />
            <q-btn
              v-if="canScanContact && !pairSaved"
              flat
              no-caps
              class="q-mt-sm"
              :label="$t('newContactDialog.scanOfflineContact')"
              :loading="scanBusy"
              :disable="pairBusy"
              @click="scanContact"
            />
            <input
              ref="fileInput"
              type="file"
              accept=".json"
              hidden
              @change="openContactFile"
            />
            <div v-if="fileError" class="text-negative" role="alert">
              {{ $t('newContactDialog.invalidFile') }}
            </div>
            <div v-if="scanError" class="text-negative" role="alert">
              {{ $t('newContactDialog.scanContactFailed') }}
            </div>
          </template>
        </q-card-section>
        <q-slide-transition>
          <q-card-section
            class="q-py-none"
            v-if="!loading && !fileError && contact === null && address.trim()"
          >
            <q-item>
              <q-item-section avatar>
                <q-icon color="negative" name="error" size="xl" />
              </q-item-section>
              <q-item-section>
                <q-item-label>{{
                  $t('newContactDialog.notFound')
                }}</q-item-label>
                <!-- TODO: Error information here -->
              </q-item-section>
            </q-item>
          </q-card-section>
          <q-card-section class="q-py-none" v-else-if="loading">
            <q-item>
              <q-item-section avatar>
                <q-skeleton type="QAvatar" />
              </q-item-section>
              <q-item-section>
                <q-item-label>
                  <q-skeleton type="text" />
                </q-item-label>
                <q-item-label caption>
                  <q-skeleton type="text" />
                </q-item-label>
              </q-item-section>
            </q-item>
          </q-card-section>
          <q-card-section v-else-if="contact" class="q-py-none">
            <q-btn
              v-if="scannedContact && canAddContact && !pairSaved"
              flat
              no-caps
              :disable="pairBusy || scanBusy"
              :label="$t('newContactDialog.pairAndDeliverContact')"
              @click="pairScannedContact"
            />
            <q-btn
              v-if="reviewedFile && canAddContact && !pairSaved"
              flat
              no-caps
              :disable="pairBusy"
              :label="$t('newContactDialog.pairOfflineInbox')"
              @click="pairInbox('offline')"
            />
            <q-btn
              v-if="reviewedFile && canAddContact && !pairSaved"
              flat
              no-caps
              :disable="pairBusy"
              :label="$t('newContactDialog.pairAsHost')"
              @click="pairInbox('host')"
            />
            <p v-if="pairSaved" role="status">
              {{
                $t(
                  scannedPair === 'delivered'
                    ? 'newContactDialog.contactDelivered'
                    : scannedPair === 'paired'
                    ? 'newContactDialog.contactDeliveryPending'
                    : pairSaved === 'host'
                    ? 'newContactDialog.hostPairSaved'
                    : 'newContactDialog.pairSaved',
                )
              }}
            </p>
            <p v-if="pairError" role="alert">
              {{ $t('newContactDialog.pairError') }}
            </p>
            <div v-if="pairedPreview" class="text-caption">
              {{ $t('newContactDialog.pairedContact') }}
            </div>
            <q-item>
              <q-item-section avatar v-if="contact?.profile?.avatar">
                <q-avatar rounded>
                  <img :src="contact?.profile?.avatar" size="xl" />
                </q-avatar>
              </q-item-section>
              <q-item-section>
                <q-item-label>{{ contact?.profile?.name }}</q-item-label>
              </q-item-section>
            </q-item>
          </q-card-section>
        </q-slide-transition>
        <q-card-actions align="right">
          <q-btn label="Cancel" color="negative" @click="cancel" />
          <q-btn
            :disable="!canAddContact || scanBusy || pairBusy"
            label="Add"
            color="primary"
            @click="addContact()"
          />
        </q-card-actions>
      </q-card>
    </q-page>
  </q-page-container>
</template>

<script lang="ts">
import { defineComponent, markRaw, ref } from 'vue'
import { QInput } from 'quasar'

import { ContactState, useContactStore } from 'src/stores/contacts'
import { RegistryHandler } from '../cashweb/registry'
import { toAPIAddress } from '../utils/address'
import { registrys, networkName } from '../utils/constants'
import { pairedWalletRecord } from '../utils/paired-wallet'
import { PublicKey } from 'bitcore-lib-xec'
import { openChat } from 'src/utils/routes'
import {
  maxContactFileSize,
  readContactFile,
} from '../cashweb/relay/contact-file'

export default defineComponent({
  data() {
    return {
      address: '',
      contact: null as Partial<ContactState> | null,
      resolvedAddress: null as {
        canonical: string
        isCurrent: () => boolean
      } | null,
      lookupGeneration: 0,
      loading: false,
      fileError: false,
      pairedPreview: false,
      reviewedFile: null as { file: File; sha256: string } | null,
      pairSaved: null as 'offline' | 'host' | null,
      pairBusy: false,
      pairError: false,
      scanBusy: false,
      scanError: false,
      scannedContact: null as string | null,
      scannedPair: null as 'paired' | 'delivered' | null,
    }
  },
  setup() {
    const contactStore = useContactStore()

    return {
      addressRef: ref<QInput | null>(null),
      fileInput: ref<HTMLInputElement | null>(null),
      testnet: networkName === 'testnet',
      addContactToStore: contactStore.addContact,
    }
  },
  computed: {
    canScanContact(): boolean {
      return !!window.finneyContactScan && !!this.$wallet?.myAddress
    },
    canAddContact(): boolean {
      return this.contact !== null && this.resolvedAddress?.isCurrent() === true
    },
  },
  beforeUnmount() {
    this.lookupGeneration += 1
  },
  methods: {
    async scanContact() {
      const scan = window.finneyContactScan
      const owner = this.$wallet?.myAddress?.toCashAddress()
      if (!scan || !owner || this.scanBusy || this.pairBusy) return
      const generation = this.lookupGeneration
      this.scanBusy = true
      this.scanError = false
      this.scannedContact = null
      const current = () =>
        generation === this.lookupGeneration &&
        owner === this.$wallet?.myAddress?.toCashAddress()
      try {
        const result = await scan.read(owner)
        if (!result || !current()) return
        const record = readContactFile(result.text, true)
        await this.lookupAddress(record.address, record)
        if (this.lookupGeneration === generation + 1 && this.canAddContact)
          this.scannedContact = result.id
      } catch {
        if (current()) this.scanError = true
      } finally {
        this.scanBusy = false
      }
    },
    async pairScannedContact() {
      const scan = window.finneyContactScan
      const id = this.scannedContact
      const contact = this.resolvedAddress
      const owner = this.$wallet?.myAddress?.toCashAddress()
      if (!scan || !id || !owner || !contact?.isCurrent() || this.pairBusy)
        return
      this.pairBusy = true
      this.pairError = false
      try {
        const outcome = await scan.pair(id, owner, contact.canonical)
        if (outcome && contact.isCurrent()) {
          this.pairSaved = 'host'
          this.scannedPair = outcome
        }
      } catch {
        if (contact.isCurrent()) this.pairError = true
      } finally {
        this.pairBusy = false
      }
    },
    async pairInbox(role: 'offline' | 'host') {
      const reviewed = this.reviewedFile
      const contact = this.resolvedAddress
      const owner = this.$wallet?.myAddress?.toCashAddress()
      if (
        !reviewed ||
        !contact?.isCurrent() ||
        !owner ||
        !window.pairOfflineInbox ||
        this.pairBusy
      )
        return
      this.pairBusy = true
      this.pairError = false
      try {
        const saved = await window.pairOfflineInbox(
          reviewed.file,
          owner,
          contact.canonical,
          reviewed.sha256,
          role,
        )
        if (contact.isCurrent() && saved) this.pairSaved = role
      } catch {
        if (contact.isCurrent()) this.pairError = true
      } finally {
        this.pairBusy = false
      }
    },
    async previewPairedContact() {
      const owner = this.$wallet?.myAddress?.toCashAddress()
      if (!owner) return
      const generation = this.lookupGeneration
      const current = () =>
        generation === this.lookupGeneration &&
        owner === this.$wallet?.myAddress?.toCashAddress() &&
        !this.address
      try {
        const text = await pairedWalletRecord('contact', owner)
        if (text === null || !current()) return
        const record = readContactFile(text)
        if (current()) await this.lookupAddress(record.address, record, true)
      } catch {
        if (current()) this.fileError = true
      }
    },
    async openContactFile(event: Event) {
      const picker = event.target as HTMLInputElement
      const file = picker.files?.[0]
      picker.value = ''
      if (!file || !this.testnet) return
      const generation = ++this.lookupGeneration
      const relay = this.$relayClient
      this.address = ''
      this.contact = null
      this.resolvedAddress = null
      this.fileError = false
      this.loading = true
      try {
        if (file.size > maxContactFileSize)
          throw Error('Contact file is too large')
        const bytes = await file.arrayBuffer()
        const record = readContactFile(new TextDecoder().decode(bytes))
        const hash =
          window.pairOfflineInbox &&
          new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        if (generation !== this.lookupGeneration || relay !== this.$relayClient)
          return
        const reviewed = hash
          ? {
              file: markRaw(file),
              sha256: Array.from(hash, byte =>
                byte.toString(16).padStart(2, '0'),
              ).join(''),
            }
          : null
        await this.lookupAddress(record.address, record, false, reviewed)
      } catch {
        if (generation === this.lookupGeneration) this.fileError = true
      } finally {
        if (generation === this.lookupGeneration) this.loading = false
      }
    },
    async lookupAddress(
      newAddress: string,
      file?: ReturnType<typeof readContactFile>,
      paired = false,
      reviewed: { file: File; sha256: string } | null = null,
    ) {
      this.address = newAddress
      this.fileError = false
      this.pairedPreview = false
      this.reviewedFile = null
      this.pairSaved = null
      this.pairError = false
      const input = newAddress.trim()
      this.scanError = false
      this.scannedContact = null
      this.scannedPair = null
      const generation = ++this.lookupGeneration
      this.contact = null
      this.resolvedAddress = null
      this.loading = Boolean(input)
      if (!input) return

      const relayClient = this.$relayClient
      const wallet = this.$wallet
      const owner = wallet?.myAddress?.toCashAddress()
      const isCurrent = () =>
        generation === this.lookupGeneration &&
        input === this.address.trim() &&
        wallet === this.$wallet &&
        owner === this.$wallet?.myAddress?.toCashAddress() &&
        relayClient === this.$relayClient
      try {
        const address = toAPIAddress(input)
        const ksHandler = new RegistryHandler({ registrys, networkName })
        if (file && address !== file.address)
          throw Error('Unexpected contact address')
        const relayURL = file
          ? ksHandler.decodeRelayUrl(address, file.registry)
          : await ksHandler.getRelayUrl(address)
        if (!isCurrent()) return
        const relayData = file
          ? relayClient.decodeRelayData(address, file.profile)
          : await relayClient.getRelayData(address)
        if (!isCurrent()) return

        this.contact = {
          ...relayData,
          lastUpdateTime: Date.now(),
          notify: true,
          relayURL: relayURL ?? null,
          profile: {
            ...relayData.profile,
            pubKey: markRaw(PublicKey.fromBuffer(relayData.profile.pubKey)),
          },
        }
        this.resolvedAddress = { canonical: address, isCurrent }
        this.reviewedFile = reviewed
        this.pairedPreview = paired
      } catch {
        if (isCurrent()) {
          this.contact = null
          this.resolvedAddress = null
          this.fileError = Boolean(file)
        }
      } finally {
        if (generation === this.lookupGeneration) this.loading = false
      }
    },
    addContact() {
      if (
        !this.canAddContact ||
        !this.contact ||
        !this.resolvedAddress ||
        this.scanBusy ||
        this.pairBusy
      )
        return

      const { canonical } = this.resolvedAddress
      this.addContactToStore({ address: canonical, contact: this.contact })
      openChat(this.$router, canonical)
    },
    cancel() {
      window.history.length > 1 ? this.$router.go(-1) : this.$router.push('/')
    },
  },
  mounted() {
    this.addressRef?.focus()
    void this.previewPairedContact()
  },
})
</script>
