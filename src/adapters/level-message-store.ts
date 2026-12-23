import { LevelMessageStore } from '../cashweb/relay/storage/level-storage'
// import { Platform } from 'quasar'

async function createStore(): Promise<LevelMessageStore> {
  // if (Platform.is.electron) {
  //   // eslint-disable-next-line @typescript-eslint/no-explicit-any
  //   return (window as any).messageStore
  // }
  const store = new LevelMessageStore('MessageStore')
  await store.Open()

  // Path doesn't matter. We're using indexdb
  return store
}

let store: Promise<LevelMessageStore> | undefined

export function getLevelMessageStore(): Promise<LevelMessageStore> {
  return (store ??= createStore())
}
