import type { LevelDB } from 'level'

export class InvalidSettingsRowError extends Error {
  constructor() {
    super('Invalid application settings row')
  }
}

export async function readSettingsRecord(storage: LevelDB, key: string) {
  try {
    return await storage.get(key)
  } catch (error) {
    if (
      error &&
      typeof error === 'object' &&
      'type' in error &&
      error.type === 'NotFoundError'
    ) {
      return undefined
    }
    throw new Error(`Unable to read application settings (${key})`)
  }
}
