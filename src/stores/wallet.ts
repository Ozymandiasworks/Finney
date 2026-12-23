import { defineStore } from 'pinia'
import { markRaw, toRaw } from 'vue'

import { calcUtxoId } from '../cashweb/wallet/helpers'
import { getLevelUtxoStore } from '../adapters/level-utxo-store'
import { HDPrivateKey } from 'bitcore-lib-xec'
import { Utxo } from 'src/cashweb/types/utxo'
import { readSettingsRecord } from './settings-record'

export interface State {
  xPrivKey: HDPrivateKey | null
  utxos: Record<string, number | undefined>
  seedPhrase: string | null
  balance: number
  feePerByte: number
  setupPending: boolean
}

const defaultWalletState: State = {
  feePerByte: 2,
  utxos: {},
  balance: 0,
  seedPhrase: null,
  xPrivKey: null,
  setupPending: false,
}

export type RestorableState = Omit<State, 'xPrivKey' | 'setupPending'> & {
  xPrivKey: unknown
  setupPending?: unknown
}

export async function rehydrateWallet(wallet: RestorableState): Promise<State> {
  const setupPending =
    wallet?.setupPending !== undefined && wallet.setupPending !== false
  if (!wallet || !wallet.xPrivKey) {
    return {
      ...defaultWalletState,
      seedPhrase: wallet?.seedPhrase ?? null,
      setupPending,
    }
  }
  let balance = 0
  const utxos: Record<string, number> = {}
  // FIXME: This shouldn't be necessary, but the GUI needs real time
  // balance updates. In the future, we should just aggregate a total over time here.
  const store = await getLevelUtxoStore()
  await store.loadData()
  const utxoMap = store.getUtxoMap()
  for (const [utxoId, utxo] of utxoMap) {
    if (!utxo.address) {
      continue
    }
    utxos[utxoId] = utxo.satoshis
    balance += utxo.satoshis
  }
  return {
    feePerByte: wallet.feePerByte || 2,
    balance,
    utxos,
    seedPhrase: wallet.seedPhrase,
    xPrivKey: markRaw(HDPrivateKey.fromObject(wallet.xPrivKey)),
    setupPending,
  }
}

export const useWalletStore = defineStore('wallet', {
  state: (): State => ({
    ...defaultWalletState,
  }),
  actions: {
    beginSetup() {
      this.setupPending = true
    },
    stageSetup(xPrivKey: HDPrivateKey, seedPhrase: string) {
      this.$patch(state => {
        state.xPrivKey = markRaw(xPrivKey)
        state.seedPhrase = seedPhrase
        state.utxos = {}
        state.balance = 0
        state.setupPending = true
      })
    },
    setSeedPhrase(seedPhrase: string) {
      this.seedPhrase = seedPhrase
    },
    removeUTXO(id: string) {
      this.balance -= this.utxos[id] ?? 0
      delete this.utxos[id]
    },
    addUTXO(utxo: Utxo) {
      const utxoId = calcUtxoId(utxo)
      if (utxoId in this.utxos) {
        return
      }
      this.balance += utxo.satoshis
      this.utxos[utxoId] = utxo.satoshis
    },
  },
  storage: {
    save(storage, state): Promise<void> {
      const wallet = {
        xPrivKey: state.xPrivKey ? toRaw(state.xPrivKey).toObject() : null,
        seedPhrase: state.seedPhrase,
        utxos: {},
        feePerByte: 2,
        balance: 0,
        setupPending: state.setupPending,
      }
      return storage.put('wallet', JSON.stringify(wallet))
    },
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    async restore(storage): Promise<Partial<State>> {
      const wallet = await readSettingsRecord(storage, 'wallet')
      if (wallet === undefined) return { ...defaultWalletState }
      let saved: unknown
      try {
        saved = JSON.parse(wallet)
      } catch {
        throw new Error('Invalid wallet settings')
      }
      if (!saved || typeof saved !== 'object' || Array.isArray(saved)) {
        throw new Error('Invalid wallet settings')
      }
      return rehydrateWallet(saved as RestorableState)
    },
  },
})
