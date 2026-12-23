import { LevelUtxoStore } from '../cashweb/wallet/storage/level-storage'

export async function createStore(): Promise<LevelUtxoStore> {
  const store = new LevelUtxoStore('outpointStorage')
  await store.Open()
  // Path doesn't matter. We're using indexdb
  return store
}

let store: Promise<LevelUtxoStore> | undefined

export function getLevelUtxoStore(): Promise<LevelUtxoStore> {
  return (store ??= createStore())
}
