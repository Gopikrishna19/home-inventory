import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { databasePath } from './database.ts'
import { readGoogleCredentials } from './google.ts'
import { migrateDatabase, recoveryMessage, restoreDatabase } from './restore.ts'

export async function prepareStartup(databaseUrl: string, googleFetch: typeof fetch = fetch) {
  const path = databasePath(databaseUrl)
  let initialError: string | null = null
  let ready = existsSync(path)
  if (!ready) {
    try {
      const credentials = await readGoogleCredentials(databaseUrl)
      if (credentials?.refreshToken && credentials.account) {
        await restoreDatabase(databaseUrl, googleFetch)
        ready = true
      }
    } catch (error) {
      initialError = recoveryMessage(error)
    }
  }
  if (ready) {
    if ((await stat(path)).size === 0) throw new Error('The existing database is empty. Preserve it and resolve the problem before starting.')
    await migrateDatabase(path)
  }
  return { ready, initialError }
}
