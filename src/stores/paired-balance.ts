import { defineStore } from 'pinia'
import { readSettingsRecord } from './settings-record'
import { maxSnapshotBytes } from '../utils/testnet-funding'
import { pairedWalletRecord } from '../utils/paired-wallet'
import { useRelayClient, useWallet } from '../utils/clients'
import type RelayClient from '../cashweb/relay'

type Observation = Awaited<ReturnType<RelayClient['reviewPairedBalance']>>
export const usePairedBalance = defineStore('paired-balance', {
  state: () => ({
    text: '',
    observation: null as Observation | null,
    unavailableFor: '',
  }),
  storage: {
    async restore(storage) {
      const value = await readSettingsRecord(storage, 'paired-balance')
      const text = value === undefined ? '' : String(value)
      return {
        text:
          typeof text === 'string' && text.length <= maxSnapshotBytes
            ? text
            : '',
      }
    },
    save(storage, state) {
      return storage.put('paired-balance', state.text)
    },
  },
})

// A cached observation can veto an older disc, but can never supply fee
// inputs. Fetch both files from the currently selected pairing for every quote.
export async function mountedFeeFunding(owner: string, peer: string) {
  const store = usePairedBalance()
  await store.restored
  const fundingText = await pairedWalletRecord('funding', owner)
  if (!fundingText) throw Error('Paired funding media unavailable')
  const base = JSON.parse(fundingText)
  const companion = await pairedWalletRecord('balance', owner)
  const cached = store.text ? JSON.parse(store.text) : null
  if (
    cached?.peer === peer &&
    cached.funding?.address === owner &&
    (cached.funding.tipHeight > base.tipHeight ||
      (cached.funding.tipHeight === base.tipHeight &&
        cached.funding.observedAt > base.observedAt))
  )
    throw Error('Older paired funding media')
  if (!companion) return fundingText
  const record = JSON.parse(companion)
  if (
    record.peer !== peer ||
    JSON.stringify(record.funding) !== JSON.stringify(base)
  )
    throw Error('Paired observation and receiving-address funding differ')
  return companion
}

// Only an authenticated local pairing can select this cache. Recheck wallet
// ownership on reopen. No totals or keys are persisted in the spendable store.
export function watchPairedBalance(ownerAddress: () => string | undefined) {
  const store = usePairedBalance()
  let stopped = false
  let timer = 0
  let previousText = ''
  let previousWallet: symbol | undefined
  async function refresh() {
    const owner = ownerAddress()
    const current = () => !stopped && ownerAddress() === owner
    try {
      if (!owner?.startsWith('ectest:')) {
        store.observation = null
        store.unavailableFor = ''
        return
      }
      await store.restored
      const contact = await pairedWalletRecord('contact', owner)
      if (!current()) return
      if (!contact) {
        store.observation = null
        store.unavailableFor = ''
        return
      }
      const peer = JSON.parse(contact).address
      const incoming = await pairedWalletRecord('balance', owner)
      if (!current()) return
      // A 204 (empty string) confirms the paired offline role without new
      // media. A missing route or a different role cannot select the cache.
      if (incoming === null) {
        store.observation = null
        store.unavailableFor = ''
        return
      }
      let text = incoming
      if (store.text) {
        let cached
        try {
          cached = JSON.parse(store.text)
        } catch {
          if (!incoming) throw Error('Unreadable saved paired observation')
        }
        if (cached?.peer === peer && cached.funding?.address === owner) {
          const newer = incoming && JSON.parse(incoming)
          if (
            !newer ||
            newer.funding.tipHeight < cached.funding.tipHeight ||
            (newer.funding.tipHeight === cached.funding.tipHeight &&
              newer.funding.observedAt < cached.funding.observedAt)
          )
            text = store.text
        }
      }
      if (!text) {
        store.observation = null
        store.unavailableFor = owner
        return
      }
      const relay = useRelayClient()
      const observedWallet = useWallet().stampRestorationBinding
      const mountedOutgoing =
        window.offlineReceiptOwner === owner &&
        text === incoming &&
        JSON.parse(text).transfers.some(
          (transfer: { direction: string }) =>
            transfer.direction === 'outgoing',
        )
      const admitsRecovery = () =>
        current() &&
        window.offlineReceiptOwner === owner &&
        store.text === text &&
        store.observation?.owner === owner &&
        store.observation.peer === peer &&
        useWallet().stampRestorationBinding === observedWallet
      if (
        text === previousText &&
        previousWallet === observedWallet &&
        store.observation?.owner === owner &&
        store.observation.peer === peer
      ) {
        // The receipt can arrive after its balance observation.
        if (
          mountedOutgoing &&
          (await relay.hasPendingPairedExport(owner, peer)) &&
          admitsRecovery()
        )
          relay.schedulePaidSendRecovery(admitsRecovery)
        return
      }
      const observation = await relay.reviewPairedBalance(text, owner, peer)
      if (!current()) return
      if (store.text !== text) store.text = text
      store.observation = observation
      store.unavailableFor = ''
      previousText = text
      previousWallet = observedWallet
      if (mountedOutgoing && admitsRecovery())
        relay.schedulePaidSendRecovery(admitsRecovery)
    } catch {
      if (current()) {
        store.observation = null
        store.unavailableFor = owner || ''
      }
    } finally {
      if (!stopped) timer = window.setTimeout(() => void refresh(), 5000)
    }
  }
  void refresh()
  return () => {
    stopped = true
    window.clearTimeout(timer)
  }
}
