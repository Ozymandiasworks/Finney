interface CloseableDatabase {
  close(): Promise<void>
}

type RelayDatabaseRole = 'messages' | 'metadata'

async function closeDatabase(
  database: CloseableDatabase | undefined,
): Promise<boolean> {
  if (database === undefined) {
    return true
  }
  try {
    await database.close()
    return true
  } catch {
    return false
  }
}

export async function closeDatabases(
  messages?: CloseableDatabase,
  metadata?: CloseableDatabase,
): Promise<void> {
  const messagesClose = closeDatabase(messages)
  const metadataClose =
    metadata === messages ? messagesClose : closeDatabase(metadata)
  const [messagesClosed, metadataClosed] = await Promise.all([
    messagesClose,
    metadataClose,
  ])

  const failedDatabaseRoles: RelayDatabaseRole[] = []
  if (!messagesClosed) {
    failedDatabaseRoles.push('messages')
  }
  if (!metadataClosed) {
    failedDatabaseRoles.push('metadata')
  }
  if (failedDatabaseRoles.length > 0) {
    throw Object.assign(new Error('Unable to close relay databases'), {
      failedDatabaseRoles: Object.freeze(failedDatabaseRoles),
    })
  }
}
