declare module 'level' {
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
    get(key: string): Promise<string>
    del(key: string): Promise<void>

    close(): Promise<void>
    clear(): Promise<void>
    iterator(options: Record<string, unknown>): LevelDBIterator
  }

  function level(localtion: string): LevelDB
  export default level
}
