import type { StateTree, StoreGeneric } from 'pinia'
import type { InjectionKey } from 'vue'

interface SettingsChange {
  store: StoreGeneric
  patch: () => StateTree
}

export const commitSettings: InjectionKey<
  (
    changes: () => SettingsChange[],
    isCurrent: () => boolean,
  ) => Promise<boolean>
> = Symbol()
