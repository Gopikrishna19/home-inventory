import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { link, mkdtemp, open, readdir, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { databasePath } from './database.ts'
import { DriveError, findDriveBackup } from './drive.ts'
import { readGoogleCredentials } from './google.ts'

const execute = promisify(execFile)

export class RestoreError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

function pathExists(path: string) {
  try {
    lstatSync(path)
    return true
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw error
  }
}

function hasSidecars(path: string) {
  return ['-wal', '-shm', '-journal'].some((suffix) => pathExists(`${path}${suffix}`))
}

function assertDestinationAvailable(path: string) {
  if (pathExists(path)) throw new RestoreError(409, 'A database already exists. It will not be overwritten.')
  if (hasSidecars(path)) {
    throw new RestoreError(409, 'SQLite sidecar files exist without the database. Stop and preserve them before continuing.')
  }
}

export async function migrateDatabase(path: string) {
  try {
    await execute('npm', ['run', 'db:migrate', '--silent'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: `file:${path}` }, timeout: 120_000,
    })
  } catch {
    throw new RestoreError(422, 'Could not migrate the database. It was not installed.')
  }
}

async function validate(path: string) {
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${path}` }) })
  try {
    const integrity = await prisma.$queryRawUnsafe<Array<{ integrity_check: string }>>('PRAGMA integrity_check')
    if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') throw new Error('Integrity check failed.')
    const tables = await prisma.$queryRawUnsafe<Array<{ name: string }>>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('Cabinet', 'Item', '_prisma_migrations')",
    )
    if (tables.length !== 3) throw new Error('Inventory tables are missing.')
    const migrations = await prisma.$queryRawUnsafe<Array<{ migration_name: string }>>(
      'SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL',
    )
    const available = new Set(await readdir(join(process.cwd(), 'prisma', 'migrations')))
    if (migrations.length === 0 || migrations.some((migration) => !available.has(migration.migration_name))) {
      throw new Error('The backup has unknown migrations.')
    }
  } catch {
    throw new RestoreError(422, 'The backup is invalid, damaged, or from a newer app version. It was not installed.')
  } finally {
    await prisma.$disconnect()
  }
}

async function install(databaseUrl: string, prepare: (candidate: string) => Promise<void>) {
  const destination = databasePath(databaseUrl)
  assertDestinationAvailable(destination)
  const directory = await mkdtemp(join(dirname(destination), `.${basename(destination)}-restore-`))
  const candidate = join(directory, 'candidate.db')
  try {
    await prepare(candidate)
    if (hasSidecars(candidate)) throw new RestoreError(409, 'The prepared database has SQLite sidecars. It was not installed.')
    assertDestinationAvailable(destination)
    try {
      await link(candidate, destination)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new RestoreError(409, 'A database appeared during recovery. It was not overwritten.')
      }
      throw error
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function restoreDatabase(databaseUrl: string, googleFetch: typeof fetch = fetch) {
  const credentials = await readGoogleCredentials(databaseUrl)
  if (!credentials?.refreshToken || !credentials.account) throw new RestoreError(409, 'Connect Google Drive first.')
  const { accessToken, file } = await findDriveBackup(credentials, googleFetch)
  if (!file) throw new RestoreError(404, 'No inventory backup was found in this Google Drive account.')
  const response = await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, {
    headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new RestoreError(502, `Could not download the Drive backup (Google returned ${response.status}).`)
  const contents = Buffer.from(await response.arrayBuffer())
  if (!contents.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))) {
    throw new RestoreError(422, 'The Drive backup is not a SQLite database. It was not installed.')
  }
  await install(databaseUrl, async (candidate) => {
    await writeFile(candidate, contents, { flag: 'wx', mode: 0o600 })
    await validate(candidate)
    await migrateDatabase(candidate)
    const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${candidate}` }) })
    try {
      const state = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
      await prisma.backupState.update({
        where: { id: 1 },
        data: {
          uploadedRevision: state.revision, clientId: credentials.clientId, account: credentials.account,
          lastSuccessAt: file.modifiedTime && !Number.isNaN(Date.parse(file.modifiedTime)) ? new Date(file.modifiedTime) : null,
          lastError: null,
        },
      })
    } finally {
      await prisma.$disconnect()
    }
    await validate(candidate)
    const current = await readGoogleCredentials(databaseUrl)
    if (current?.clientId !== credentials.clientId || current.refreshToken !== credentials.refreshToken || current.account !== credentials.account) {
      throw new RestoreError(409, 'Google Drive connection changed during recovery. Try again.')
    }
  })
}

export async function createDatabase(databaseUrl: string) {
  await install(databaseUrl, async (candidate) => {
    const file = await open(candidate, 'wx', 0o600)
    await file.close()
    await migrateDatabase(candidate)
    await validate(candidate)
  })
}

export function recoveryMessage(error: unknown) {
  if (error instanceof RestoreError || error instanceof DriveError) return error.message
  return 'Recovery failed. Check the server logs and try again.'
}
