import { boot } from 'quasar/wrappers'
import { createPinia } from 'pinia'
import { ref } from 'vue'
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import type { StateTree } from 'pinia'
import level, { LevelDB, LevelDBBatchOperation } from 'level'
import { displayNetwork, STORE_SCHEMA_VERSION } from '../utils/constants'
import {
  InvalidSettingsRowError,
  readSettingsRecord,
} from 'src/stores/settings-record'
import { commitSettings } from 'src/stores/settings-batch'

export type StoreMetadata = {
  networkName: string
  version: number
}

type SettingsWriter = Pick<LevelDB, 'put'>

export interface StorageOptions<S extends StateTree> {
  save: (storage: SettingsWriter, state: S) => Promise<void>
  restore: (
    storage: LevelDB,
    metadata: StoreMetadata,
    state: S,
  ) => Promise<Partial<S>>
  restoreWithAdmission?: (
    storage: LevelDB,
  ) => Promise<{ state: Partial<S>; admission: 'valid' | 'missing' }>
}

export type SettingsAdmission =
  | 'loading'
  | 'valid'
  | 'missing'
  | 'blocked-read'
  | 'blocked-invalid'

declare module 'pinia' {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  export interface DefineStoreOptionsBase<S extends StateTree, Store> {
    /**
     * Persist store in storage.
     * @docs https://github.com/prazdevs/pinia-plugin-persistedstate.
     */
    storage?: StorageOptions<S>
  }

  export interface PiniaCustomProperties {
    restored: Promise<boolean>
    saveSettings(): Promise<void>
    settingsAdmission: SettingsAdmission
    retrySettingsRestore(): Promise<boolean>
  }
}

async function readStoreMetadata(storage: LevelDB): Promise<StoreMetadata> {
  const defaults = {
    networkName: displayNetwork,
    version: STORE_SCHEMA_VERSION,
  }
  const data = await readSettingsRecord(storage, 'storeMetadata')
  if (data === undefined) return defaults
  try {
    const metadata: unknown = JSON.parse(data)
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw new Error()
    }
    const stored = metadata as Partial<StoreMetadata>
    const networkName = stored.networkName ?? defaults.networkName
    const version = stored.version ?? defaults.version
    if (
      typeof networkName !== 'string' ||
      !networkName ||
      !Number.isSafeInteger(version) ||
      version < 0
    ) {
      throw new Error()
    }
    return { networkName, version }
  } catch {
    throw new Error('Invalid application settings metadata')
  }
}

export default boot(({ app }) => {
  const pinia = createPinia()

  app.use(pinia)
  const storage = level('vuex-store')
  const metadataPromise = readStoreMetadata(storage)
  void metadataPromise.catch(() => undefined)

  const serializers = new WeakMap<object, StorageOptions<StateTree>['save']>()
  const publishing = new Set<object>()
  let writeTail: Promise<unknown> = Promise.resolve()
  function queueWrite<T>(operation: () => Promise<T>) {
    const write = writeTail.then(operation)
    writeTail = write.catch(() => undefined)
    return write
  }

  app.provide(commitSettings, (changes, isCurrent) =>
    queueWrite(async () => {
      if (!isCurrent()) return false
      const entries = changes()
      await Promise.all(entries.map(({ store }) => store.restored))
      if (!isCurrent()) return false

      const operations: LevelDBBatchOperation[] = []
      const keys = new Set<string>()
      for (const { store, patch } of entries) {
        if (
          store.settingsAdmission !== 'valid' &&
          store.settingsAdmission !== 'missing'
        ) {
          throw new Error('Settings row is not writable')
        }
        const save = serializers.get(store)
        if (!save) throw new Error('Store has no settings persistence')
        await save(
          {
            async put(key, value) {
              if (keys.has(key)) throw new Error('Duplicate settings batch key')
              keys.add(key)
              operations.push({ type: 'put', key, value })
            },
          },
          { ...store.$state, ...patch() },
        )
      }
      if (!isCurrent()) return false
      if (
        entries.some(
          ({ store }) =>
            store.settingsAdmission !== 'valid' &&
            store.settingsAdmission !== 'missing',
        )
      ) {
        throw new Error('Settings row is not writable')
      }
      await storage.batch(operations)
      // Publish acknowledged settings before queued background writes resume,
      // even if the screen that admitted the batch has been retired.
      for (const { store, patch } of entries) {
        publishing.add(store)
        try {
          // Recompute derived changes so they preserve edits made during I/O.
          store.$patch(state => Object.assign(state, patch()))
        } finally {
          publishing.delete(store)
        }
      }
      return isCurrent()
    }),
  )

  pinia.use(({ store, options }) => {
    if (!options.storage) {
      return {
        restored: Promise.resolve(true),
        settingsAdmission: 'valid' as SettingsAdmission,
        retrySettingsRestore: () => Promise.resolve(false),
        saveSettings: () =>
          Promise.reject(new Error('Store has no settings persistence')),
      }
    }
    const { save, restore, restoreWithAdmission } = options.storage
    serializers.set(store, save)

    const settingsAdmission = ref<SettingsAdmission>(
      restoreWithAdmission ? 'loading' : 'valid',
    )
    let malformedSeen = false
    let retryPending: Promise<boolean> | undefined
    const writable = () =>
      settingsAdmission.value === 'valid' ||
      settingsAdmission.value === 'missing'

    async function restoreProtected(): Promise<boolean> {
      if (!restoreWithAdmission) return false
      // Keep the gate closed for the whole read, including a pending retry.
      settingsAdmission.value = 'loading'
      try {
        const result = await restoreWithAdmission(storage)
        if (result.admission === 'missing' && malformedSeen) {
          settingsAdmission.value = 'blocked-invalid'
          return false
        }
        publishing.add(store)
        try {
          // Pinia's object-form patch merges nested records. Replace each
          // recovered root field inside one synchronous patch so edits made
          // while blocked cannot survive in nested maps or a later save.
          store.$patch(state => {
            for (const key of Object.keys(state)) delete state[key]
            Object.assign(state, result.state)
          })
        } finally {
          publishing.delete(store)
        }
        malformedSeen = false
        settingsAdmission.value = result.admission
        return true
      } catch (error) {
        if (error instanceof InvalidSettingsRowError) malformedSeen = true
        settingsAdmission.value = malformedSeen
          ? 'blocked-invalid'
          : 'blocked-read'
        return false
      }
    }

    const restored = metadataPromise.then(async metadata => {
      if (restoreWithAdmission) {
        await restoreProtected()
      } else {
        const partialState = await restore(storage, metadata, store.$state)
        store.$patch(partialState)
      }
      store.$subscribe(() => {
        if (publishing.has(store)) return
        if (!writable()) return
        void queueWrite(() => {
          if (!writable()) return Promise.resolve()
          return save(storage, store.$state)
        }).catch(() => console.error('Unable to save application settings'))
      })
      return true
    })
    void restored.catch(() => undefined)

    return {
      restored,
      // Pinia unwraps plugin refs on the store; storeToRefs exposes the ref again.
      settingsAdmission: settingsAdmission as unknown as SettingsAdmission,
      retrySettingsRestore() {
        if (!restoreWithAdmission) return Promise.resolve(false)
        if (!retryPending) {
          retryPending = restored
            .then(() => restoreProtected())
            .finally(() => {
              retryPending = undefined
            })
        }
        return retryPending
      },
      async saveSettings() {
        await restored
        if (!writable()) throw new Error('Settings row is not writable')
        await queueWrite(() => {
          if (!writable()) throw new Error('Settings row is not writable')
          return save(storage, store.$state)
        })
      },
    }
  })
})
