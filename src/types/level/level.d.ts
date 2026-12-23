declare module 'level' {
  export type LevelDBBatchOperation =
    | { type: 'put'; key: string; value: string }
    | { type: 'del'; key: string }

  export class LevelDBIterator {
    next(
      callback: (error: Error | null, key?: string, value?: string) => void,
    ): void
    next(): Promise<[string, string] | undefined>
    end(callback: (error?: Error | null) => void): void
    end(): Promise<void>
  }

  export class LevelDB {
    put(key: string, value: string): Promise<void>
    batch(
      operations: LevelDBBatchOperation[],
      options?: { sync?: boolean },
    ): Promise<void>
    get(key: string): Promise<string>
    del(key: string, options?: { sync?: boolean }): Promise<void>

    close(): Promise<void>
    clear(options?: { lt?: string; gt?: string }): Promise<void>
    iterator(options: Record<string, unknown>): LevelDBIterator
  }

  function level(localtion: string): LevelDB
  export default level
}
