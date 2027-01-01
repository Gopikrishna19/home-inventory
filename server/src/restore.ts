import { execFile } from 'node:child_process'
import { lstatSync } from 'node:fs'
import { chmod, copyFile, link, lstat, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { randomUUID } from 'node:crypto'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { databasePath } from './database.ts'
import { DriveError, findDriveBackup, type DriveFile } from './drive.ts'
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
    const foreignKeys = await prisma.$queryRawUnsafe<Array<unknown>>('PRAGMA foreign_key_check')
    if (foreignKeys.length) throw new Error('Foreign key check failed.')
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

async function validateSchema(path: string) {
  try {
    await execute('npm', ['exec', 'prisma', '--', 'migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: `file:${path}` }, timeout: 120_000,
    })
  } catch {
    throw new RestoreError(422, 'The backup schema does not match this app or could not be checked. It was not installed.')
  }
}

async function prepareSnapshot(candidate: string, contents: Buffer) {
  if (!contents.subarray(0, 16).equals(Buffer.from('SQLite format 3\0'))) {
    throw new RestoreError(422, 'The backup is not a SQLite database. It was not installed.')
  }
  await writeFile(candidate, contents, { flag: 'wx', mode: 0o600 })
  await validate(candidate)
  await migrateDatabase(candidate)
  await validate(candidate)
  await validateSchema(candidate)
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${candidate}` }) })
  try {
    const { uploadLimitMiB } = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
    if (!Number.isInteger(uploadLimitMiB) || uploadLimitMiB < 1 || uploadLimitMiB > 1024) {
      throw new RestoreError(422, 'The backup has an invalid upload limit. It was not installed.')
    }
  } finally {
    await prisma.$disconnect()
  }
}

export async function validateUpload(databaseUrl: string, contents: Buffer) {
  const destination = databasePath(databaseUrl)
  const directory = await mkdtemp(join(dirname(destination), `.${basename(destination)}-validate-`))
  try {
    await prepareSnapshot(join(directory, 'candidate.db'), contents)
  } finally {
    await rm(directory, { recursive: true, force: true })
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

async function prepareDriveRestore(databaseUrl: string, candidate: string, googleFetch: typeof fetch, expected?: DriveFile) {
  const credentials = await readGoogleCredentials(databaseUrl)
  if (!credentials?.refreshToken || !credentials.account) throw new RestoreError(409, 'Connect Google Drive first.')
  const { accessToken, file } = await findDriveBackup(credentials, googleFetch)
  if (!file) throw new RestoreError(404, 'No inventory backup was found in this Google Drive account.')
  if (expected && (expected.id !== file.id || expected.modifiedTime !== file.modifiedTime)) {
    throw new RestoreError(409, 'The Drive backup changed. Review it before restoring.')
  }
  const response = await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media`, {
    headers: { authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(120_000),
  })
  if (!response.ok) throw new RestoreError(502, `Could not download the Drive backup (Google returned ${response.status}).`)
  const contents = Buffer.from(await response.arrayBuffer())
  await prepareSnapshot(candidate, contents)
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${candidate}` }) })
  try {
    const state = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
    await prisma.backupState.update({
      where: { id: 1 },
      data: {
        uploadedRevision: state.revision, clientId: credentials.clientId, account: credentials.account,
        driveFileId: file.id, driveModifiedAt: file.modifiedTime,
        lastSuccessAt: new Date(file.modifiedTime), lastError: null,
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
  const latest = await findDriveBackup(current, googleFetch)
  if (latest.file?.id !== file.id || latest.file.modifiedTime !== file.modifiedTime) {
    throw new RestoreError(409, 'The Drive backup changed during recovery. Try again.')
  }
}

export async function restoreDatabase(databaseUrl: string, googleFetch: typeof fetch = fetch) {
  await install(databaseUrl, (candidate) => prepareDriveRestore(databaseUrl, candidate, googleFetch))
}

export class RestoreRollbackError extends Error {}

export async function restoreExistingDatabase(
  databaseUrl: string, prisma: PrismaClient, prepare: (candidate: string) => Promise<void>,
) {
  const destination = databasePath(databaseUrl)
  const original = await lstat(destination, { bigint: true })
  if (!original.isFile()) throw new RestoreError(409, 'The existing database is not a regular file. It was not replaced.')
  const directory = await mkdtemp(join(dirname(destination), `.${basename(destination)}-restore-`))
  const candidate = join(directory, 'candidate.db')
  const previous = join(dirname(destination), `.${basename(destination)}-before-restore-${randomUUID()}.db`)
  let replaced = false
  try {
    await prepare(candidate)
    if (hasSidecars(candidate)) throw new RestoreError(409, 'The prepared database has SQLite sidecars. It was not installed.')
    const beforeSnapshot = await lstat(destination, { bigint: true })
    if (beforeSnapshot.dev !== original.dev || beforeSnapshot.ino !== original.ino) {
      throw new RestoreError(409, 'The local database changed during recovery. It was not replaced.')
    }
    const backupFile = await open(previous, 'wx', 0o600)
    await backupFile.close()
    await prisma.$executeRaw`VACUUM INTO ${previous}`
    await chmod(previous, 0o600)
    const afterSnapshot = await lstat(destination, { bigint: true })
    if (afterSnapshot.dev !== beforeSnapshot.dev || afterSnapshot.ino !== beforeSnapshot.ino
      || afterSnapshot.mtimeNs !== beforeSnapshot.mtimeNs || afterSnapshot.ctimeNs !== beforeSnapshot.ctimeNs
      || afterSnapshot.size !== beforeSnapshot.size) {
      throw new RestoreError(409, 'The local database changed during recovery. It was not replaced.')
    }
    await prisma.$disconnect()
    const current = await lstat(destination, { bigint: true })
    if (current.dev !== afterSnapshot.dev || current.ino !== afterSnapshot.ino
      || current.mtimeNs !== afterSnapshot.mtimeNs || current.ctimeNs !== afterSnapshot.ctimeNs
      || current.size !== afterSnapshot.size || hasSidecars(destination)) {
      throw new RestoreError(409, 'The local database changed or has SQLite sidecars. It was not replaced.')
    }
    await rename(candidate, destination)
    replaced = true
    await prisma.$connect()
    await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
  } catch (error) {
    if (replaced) {
      try {
        await prisma.$disconnect()
        if (hasSidecars(destination)) throw new Error('SQLite sidecars remain.')
        const rollback = join(directory, 'rollback.db')
        await copyFile(previous, rollback)
        await rename(rollback, destination)
        await prisma.$connect()
      } catch {
        throw new RestoreRollbackError('Restore failed and automatic rollback could not finish. Stop the app; the previous database is preserved beside it.')
      }
    } else {
      await prisma.$connect()
    }
    throw error
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function restoreExistingDrive(databaseUrl: string, prisma: PrismaClient, googleFetch: typeof fetch, expected: DriveFile) {
  await restoreExistingDatabase(databaseUrl, prisma, (candidate) => prepareDriveRestore(databaseUrl, candidate, googleFetch, expected))
}

async function prepareUpload(candidate: string, contents: Buffer) {
  await prepareSnapshot(candidate, contents)
  // Forget the uploaded file's Drive history so an existing remote backup is treated as a conflict.
  const restored = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${candidate}` }) })
  try {
    await restored.backupState.update({
      where: { id: 1 },
      data: { uploadedRevision: 0, clientId: null, account: null, driveFileId: null, driveModifiedAt: null, lastSuccessAt: null, lastError: null },
    })
  } finally {
    await restored.$disconnect()
  }
}

export async function restoreExistingUpload(databaseUrl: string, prisma: PrismaClient, contents: Buffer) {
  await restoreExistingDatabase(databaseUrl, prisma, (candidate) => prepareUpload(candidate, contents))
}

export async function restoreUpload(databaseUrl: string, contents: Buffer) {
  await install(databaseUrl, (candidate) => prepareUpload(candidate, contents))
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
