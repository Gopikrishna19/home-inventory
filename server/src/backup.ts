import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { readGoogleCredentials } from './google.ts'
import { DriveError, findDriveBackup, type DriveFile } from './drive.ts'

const debounceMs = 5 * 60_000

export class BackupError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message)
  }
}

function failure(statusCode: number, message: string) {
  return new BackupError(statusCode, message)
}

export function createBackup(
  prisma: PrismaClient, databaseUrl: string, googleFetch: typeof fetch, log: FastifyInstance['log'],
  timing: { delayMs: number } = { delayMs: debounceMs },
) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let active: Promise<void> | undefined
  let checking: Promise<void> | undefined
  let stopped = false
  let retryNotBefore = 0
  let syncState: 'checking' | 'disconnected' | 'ready' | 'conflict' | 'unavailable' = 'checking'
  let syncError: string | null = null
  let remoteFile: DriveFile | null = null
  let inspecting: Promise<void> | undefined

  function hasConflict(state: { clientId: string | null; account: string | null; driveFileId: string | null; driveModifiedAt: string | null },
    credentials: { clientId: string; account?: string }, file: DriveFile | undefined) {
    if (!file) return Boolean(state.driveFileId || state.driveModifiedAt)
    return state.clientId !== credentials.clientId || state.account !== credentials.account
      || state.driveFileId !== file.id || state.driveModifiedAt !== file.modifiedTime
  }

  async function check() {
    if (stopped) return
    if (inspecting) return inspecting
    const operation = (async () => {
      if (active) {
        try {
          await active
        } catch {
          // The upload has already reported its failure.
        }
      }
      syncState = 'checking'
      syncError = null
      try {
        const [state, credentials] = await Promise.all([
          prisma.backupState.findUniqueOrThrow({ where: { id: 1 } }), readGoogleCredentials(databaseUrl),
        ])
        if (!credentials?.refreshToken || !credentials.account) {
          syncState = 'disconnected'
          remoteFile = null
          return
        }
        const { file } = await findDriveBackup(credentials, googleFetch)
        const current = await readGoogleCredentials(databaseUrl)
        if (current?.clientId !== credentials.clientId || current.refreshToken !== credentials.refreshToken || current.account !== credentials.account) {
          throw failure(409, 'Google Drive connection changed. Check again.')
        }
        remoteFile = file ?? null
        syncState = hasConflict(state, credentials, file) ? 'conflict' : 'ready'
        if (syncState === 'conflict') syncError = 'The Drive backup has changed or its history is unknown. Choose whether to back up this inventory or restore from Drive.'
      } catch (error) {
        syncState = 'unavailable'
        remoteFile = null
        syncError = error instanceof DriveError || error instanceof BackupError ? error.message : 'Could not check the Drive backup. Automatic backups are paused.'
        log.error({ message: syncError }, 'Drive backup check failed')
      }
    })()
    inspecting = operation
    try {
      await operation
    } finally {
      if (inspecting === operation) inspecting = undefined
    }
  }

  function schedule(delay = timing.delayMs) {
    if (stopped || timer) return
    timer = setTimeout(() => {
      timer = undefined
      const check = automaticBackup()
      checking = check
      void check.finally(() => { if (checking === check) checking = undefined }).catch(() => {})
    }, delay)
    timer.unref()
  }

  async function status() {
    const [state, credentials] = await Promise.all([
      prisma.backupState.findUniqueOrThrow({ where: { id: 1 } }),
      readGoogleCredentials(databaseUrl),
    ])
    const connected = Boolean(credentials?.refreshToken && credentials.account)
    const sameAccount = connected && state.clientId === credentials?.clientId && state.account === credentials?.account
    return {
      enabled: state.enabled,
      uploadLimitMiB: state.uploadLimitMiB,
      connected,
      pending: state.revision > state.uploadedRevision
        || (connected && !sameAccount),
      inProgress: Boolean(active),
      lastSuccessAt: sameAccount ? state.lastSuccessAt : null,
      lastError: state.lastError,
      syncState: connected ? syncState : 'disconnected',
      syncError: connected ? syncError : null,
      remoteFile: connected ? remoteFile : null,
    }
  }

  async function performBackup(override?: { fileId: string | null; modifiedTime: string | null }) {
    const credentials = await readGoogleCredentials(databaseUrl)
    if (!credentials?.refreshToken || !credentials.account) {
      throw failure(409, 'Connect Google Drive before backing up.')
    }
    const state = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
    const directory = await mkdtemp(join(tmpdir(), 'home-inventory-backup-'))
    const snapshot = join(directory, 'home-inventory.db')
    try {
      const lookup = async () => {
        try {
          return await findDriveBackup(credentials, googleFetch)
        } catch (error) {
          syncState = 'unavailable'
          remoteFile = null
          syncError = error instanceof DriveError ? error.message : 'Could not check the Drive backup. Automatic backups are paused.'
          throw error
        }
      }
      const { file: existing } = await lookup()
      remoteFile = existing ?? null
      if (override && (override.fileId !== (existing?.id ?? null) || override.modifiedTime !== (existing?.modifiedTime ?? null))) {
        syncState = 'conflict'
        syncError = 'The Drive backup changed again. Review it before trying again.'
        throw failure(409, syncError)
      }
      if (hasConflict(state, credentials, existing) && !override) {
        syncState = 'conflict'
        syncError = 'The Drive backup has changed or its history is unknown. Choose whether to back up this inventory or restore from Drive.'
        throw failure(409, syncError)
      }
      await prisma.$executeRaw`VACUUM INTO ${snapshot}`
      const content = await readFile(snapshot)
      const current = await readGoogleCredentials(databaseUrl)
      if (current?.clientId !== credentials.clientId || current.refreshToken !== credentials.refreshToken || current.account !== credentials.account) {
        throw failure(409, 'Google Drive connection changed during the backup. Try again.')
      }
      const { accessToken, file: latest } = await lookup()
      if ((existing?.id ?? null) !== (latest?.id ?? null) || (existing?.modifiedTime ?? null) !== (latest?.modifiedTime ?? null)) {
        remoteFile = latest ?? null
        syncState = 'conflict'
        syncError = 'The Drive backup changed during backup. Review it before trying again.'
        throw failure(409, syncError)
      }
      let upload: Response
      if (existing) {
        upload = await googleFetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media&fields=id,modifiedTime`, {
          method: 'PATCH', headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/vnd.sqlite3' },
          body: content, signal: AbortSignal.timeout(120_000),
        })
      } else {
        const boundary = `home-inventory-${randomBytes(16).toString('hex')}`
        const metadata = JSON.stringify({
          name: 'home-inventory.db', mimeType: 'application/vnd.sqlite3',
          appProperties: { app: 'home-nfc-inventory', role: 'sqlite-backup' },
        })
        const body = Buffer.concat([
          Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadata}\r\n--${boundary}\r\nContent-Type: application/vnd.sqlite3\r\n\r\n`),
          content, Buffer.from(`\r\n--${boundary}--\r\n`),
        ])
        upload = await googleFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,modifiedTime', {
          method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': `multipart/related; boundary=${boundary}` },
          body, signal: AbortSignal.timeout(120_000),
        })
      }
      if (!upload.ok) {
        respectRetryAfter(upload.status, upload.headers.get('retry-after'))
        throw failure(502, `Google Drive backup failed (Google returned ${upload.status}).`)
      }
      const uploaded: { id?: string; modifiedTime?: string } = await upload.json()
      if (typeof uploaded.id !== 'string' || !uploaded.id || typeof uploaded.modifiedTime !== 'string'
        || Number.isNaN(Date.parse(uploaded.modifiedTime)) || (existing && uploaded.id !== existing.id)) {
        throw failure(502, 'Google returned invalid backup metadata. Automatic backups are paused until the conflict is resolved.')
      }
      const afterUpload = await readGoogleCredentials(databaseUrl)
      if (afterUpload?.clientId !== credentials.clientId || afterUpload.refreshToken !== credentials.refreshToken || afterUpload.account !== credentials.account) {
        throw failure(409, 'Google Drive connection changed during the backup. Try again.')
      }
      await prisma.backupState.update({
        where: { id: 1 },
        data: {
          uploadedRevision: state.revision, lastSuccessAt: new Date(), lastError: null,
          clientId: credentials.clientId, account: credentials.account,
          driveFileId: uploaded.id, driveModifiedAt: uploaded.modifiedTime,
        },
      })
      remoteFile = { id: uploaded.id, modifiedTime: uploaded.modifiedTime }
      syncState = 'ready'
      syncError = null
    } catch (error) {
      if (error instanceof DriveError) {
        respectRetryAfter(error.googleStatus, error.retryAfter)
        throw failure(error.statusCode, error.message)
      }
      throw error
    } finally {
      await unlink(snapshot).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      await rmdir(directory)
    }
  }

  function respectRetryAfter(status?: number, header?: string | null) {
    if (status !== 429 && status !== 503) return
    if (!header) return
    const seconds = Number(header)
    const retryAt = Number.isFinite(seconds) ? Date.now() + seconds * 1000 : Date.parse(header)
    if (Number.isFinite(retryAt)) retryNotBefore = Math.max(retryNotBefore, retryAt)
  }

  function runBackup(override?: { fileId: string | null; modifiedTime: string | null }) {
    const operation = (async () => {
      try {
        if (inspecting) await inspecting
        await performBackup(override)
      } catch (error) {
        const message = error instanceof BackupError ? error.message : 'Backup failed. Check the server logs and try again.'
        const code = error instanceof Error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
        log.error({ message, code }, 'Drive backup failed')
        await prisma.backupState.update({ where: { id: 1 }, data: { lastError: message } })
        if (error instanceof BackupError) throw error
        throw failure(502, message)
      }
    })()
    active = operation
    void operation.finally(() => { if (active === operation) active = undefined }).catch(() => {})
    return operation
  }

  async function automaticBackup() {
    try {
      const state = await status()
      if (!stopped && state.enabled && state.connected && state.pending && !active && Date.now() >= retryNotBefore) await runBackup()
    } catch (error) {
      log.error({ message: error instanceof Error ? error.message : 'Unknown error' }, 'Automatic backup check failed')
    } finally {
      try {
        const state = await status()
        if (state.enabled && state.pending) schedule(Math.max(timing.delayMs, retryNotBefore - Date.now()))
      } catch (error) {
        log.error({ message: error instanceof Error ? error.message : 'Unknown error' }, 'Could not check backup status')
        schedule()
      }
    }
  }

  async function manualBackup(override?: { fileId: string | null; modifiedTime: string | null }) {
    while (active) {
      try {
        await active
      } catch {
        // The failed attempt has already been recorded; this is a fresh retry.
      }
    }
    if (Date.now() < retryNotBefore) throw failure(429, 'Google asked the app to wait before retrying. Try again later.')
    await runBackup(override)
    return status()
  }

  async function stop() {
    stopped = true
    if (timer) {
      clearTimeout(timer)
      timer = undefined
    }
    if (checking) await checking
    if (inspecting) await inspecting
    if (active) {
      try {
        await active
      } catch {
        // The failure is already recorded.
      }
    }
  }

  async function recheck() {
    if (stopped) return
    if (inspecting) await inspecting
    if (stopped) return
    await check()
  }

  function start() {
    stopped = false
    void recheck()
    schedule()
  }

  return { schedule, status, manualBackup, stop, start, recheck }
}
