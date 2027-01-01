import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { readGoogleCredentials } from './google.ts'
import { DriveError, findDriveBackup } from './drive.ts'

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
      connected,
      pending: state.revision > state.uploadedRevision
        || (connected && !sameAccount),
      inProgress: Boolean(active),
      lastSuccessAt: sameAccount ? state.lastSuccessAt : null,
      lastError: state.lastError,
    }
  }

  async function performBackup() {
    const credentials = await readGoogleCredentials(databaseUrl)
    if (!credentials?.refreshToken || !credentials.account) {
      throw failure(409, 'Connect Google Drive before backing up.')
    }
    const state = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
    const directory = await mkdtemp(join(tmpdir(), 'home-inventory-backup-'))
    const snapshot = join(directory, 'home-inventory.db')
    try {
      await prisma.$executeRaw`VACUUM INTO ${snapshot}`
      const content = await readFile(snapshot)
      const { accessToken, file: existing } = await findDriveBackup(credentials, googleFetch)
      const current = await readGoogleCredentials(databaseUrl)
      if (current?.clientId !== credentials.clientId || current.refreshToken !== credentials.refreshToken || current.account !== credentials.account) {
        throw failure(409, 'Google Drive connection changed during the backup. Try again.')
      }
      let upload: Response
      if (existing) {
        if (state.clientId !== credentials.clientId || state.account !== credentials.account) {
          throw failure(409, 'An existing Drive backup belongs to an unassociated inventory. Restore it instead of overwriting it.')
        }
        upload = await googleFetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media`, {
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
        upload = await googleFetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
          method: 'POST', headers: { authorization: `Bearer ${accessToken}`, 'content-type': `multipart/related; boundary=${boundary}` },
          body, signal: AbortSignal.timeout(120_000),
        })
      }
      if (!upload.ok) {
        respectRetryAfter(upload.status, upload.headers.get('retry-after'))
        throw failure(502, `Google Drive backup failed (Google returned ${upload.status}).`)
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
        },
      })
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

  function runBackup() {
    const operation = (async () => {
      try {
        await performBackup()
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

  async function manualBackup() {
    while (active) {
      try {
        await active
      } catch {
        // The failed attempt has already been recorded; this is a fresh retry.
      }
    }
    if (Date.now() < retryNotBefore) throw failure(429, 'Google asked the app to wait before retrying. Try again later.')
    await runBackup()
    return status()
  }

  async function stop() {
    stopped = true
    if (timer) clearTimeout(timer)
    if (checking) await checking
    if (active) {
      try {
        await active
      } catch {
        // The failure is already recorded.
      }
    }
  }

  return { schedule, status, manualBackup, stop }
}
