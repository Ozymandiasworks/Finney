interface CloseableDatabase {
  close(): Promise<void>
}

export async function closeDatabases(
  ...databases: Array<CloseableDatabase | undefined>
): Promise<void> {
  const results = await Promise.all(
    Array.from(new Set(databases), async database => {
      if (database === undefined) {
        return true
      }
      try {
        await database.close()
        return true
      } catch {
        return false
      }
    }),
  )
  if (results.some(closed => !closed)) {
    throw new Error('Unable to close relay databases')
  }
}
