import { existsSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'

export function databasePath(databaseUrl: string) {
  if (!databaseUrl.startsWith('file:')) throw new Error('DATABASE_URL must be a SQLite file URL.')
  const path = databaseUrl.slice('file:'.length)
  if (!path || path.includes('?')) throw new Error('DATABASE_URL must be a SQLite file path without query parameters.')
  return resolve(path)
}

export function safeDatabaseUrl(databaseUrl = process.env.DATABASE_URL ?? 'file:./prisma/home-inventory.db') {
  if (!databaseUrl.startsWith('file:')) return databaseUrl
  const path = databasePath(databaseUrl)
  if (basename(path) === 'home-inventory.db' && !existsSync(path)) {
    const oldDatabase = join(dirname(path), 'inventory.db')
    if ([oldDatabase, `${oldDatabase}-wal`, `${oldDatabase}-journal`].some(existsSync)) {
      throw new Error('Found the old inventory.db. Stop the app and rename it to home-inventory.db before starting or migrating; preserve any SQLite sidecar files.')
    }
  }
  return databaseUrl
}
