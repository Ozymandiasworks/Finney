import { LevelUtxoStore } from '../cashweb/wallet/storage/level-storage'

export async function createStore(): Promise<LevelUtxoStore> {
  const store = new LevelUtxoStore('outpointStorage')
  await store.Open()
  // Path doesn't matter. We're using indexdb
  return store
}

let store: Promise<LevelUtxoStore> | undefined

export function getLevelUtxoStore(): Promise<LevelUtxoStore> {
  if (!store) {
    store = createStore()
    // Keep the original rejection available to the consumer.
    void store.catch(() => undefined)
  }
  return store
}
