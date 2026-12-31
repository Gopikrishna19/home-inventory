import { existsSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'

export function safeDatabaseUrl(databaseUrl = process.env.DATABASE_URL ?? 'file:./prisma/home-inventory.db') {
  if (!databaseUrl.startsWith('file:')) return databaseUrl
  const databasePath = decodeURIComponent(databaseUrl.slice('file:'.length).split('?')[0])
  if (basename(databasePath) === 'home-inventory.db' && !existsSync(databasePath)) {
    const oldDatabase = join(dirname(databasePath), 'inventory.db')
    if ([oldDatabase, `${oldDatabase}-wal`, `${oldDatabase}-journal`].some(existsSync)) {
      throw new Error('Found the old inventory.db. Stop the app and rename it to home-inventory.db before starting or migrating; preserve any SQLite sidecar files.')
    }
  }
  return databaseUrl
}
