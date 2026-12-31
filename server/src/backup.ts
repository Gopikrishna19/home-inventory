import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { readGoogleCredentials } from './google.ts'

const debounceMs = 5 * 60_000
const backupQuery = "appProperties has { key='app' and value='home-nfc-inventory' } and appProperties has { key='role' and value='sqlite-backup' } and trashed = false"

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
      const tokenResponse = await googleFetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: credentials.clientId, client_secret: credentials.clientSecret,
          refresh_token: credentials.refreshToken, grant_type: 'refresh_token',
        }),
        signal: AbortSignal.timeout(30_000),
      })
      if (!tokenResponse.ok) {
        respectRetryAfter(tokenResponse)
        if (tokenResponse.status === 429 || tokenResponse.status >= 500) throw failure(502, `Google authorization is temporarily unavailable (${tokenResponse.status}).`)
        throw failure(502, 'Google authorization failed. Reconnect Google Drive.')
      }
      const token: { access_token?: string } = await tokenResponse.json()
      if (!token.access_token) throw failure(502, 'Google did not return an access token.')
      const query = new URL('https://www.googleapis.com/drive/v3/files')
      query.search = new URLSearchParams({ q: backupQuery, spaces: 'drive', fields: 'nextPageToken,files(id)', pageSize: '2' }).toString()
      const search = await googleFetch(query, {
        headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(30_000),
      })
      if (!search.ok) {
        respectRetryAfter(search)
        throw failure(502, `Could not find the Drive backup (Google returned ${search.status}).`)
      }
      const matches: { files?: Array<{ id: string }>; nextPageToken?: string } = await search.json()
      if (!Array.isArray(matches.files)) throw failure(502, 'Google returned an invalid backup file list.')
      if (matches.files.length > 1 || matches.nextPageToken) {
        throw failure(409, 'More than one backup file was found in Drive. Resolve the duplicates before backing up.')
      }
      const current = await readGoogleCredentials(databaseUrl)
      if (current?.clientId !== credentials.clientId || current.refreshToken !== credentials.refreshToken || current.account !== credentials.account) {
        throw failure(409, 'Google Drive connection changed during the backup. Try again.')
      }
      let upload: Response
      const existing = matches.files[0]
      if (existing) {
        upload = await googleFetch(`https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(existing.id)}?uploadType=media`, {
          method: 'PATCH', headers: { authorization: `Bearer ${token.access_token}`, 'content-type': 'application/vnd.sqlite3' },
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
          method: 'POST', headers: { authorization: `Bearer ${token.access_token}`, 'content-type': `multipart/related; boundary=${boundary}` },
          body, signal: AbortSignal.timeout(120_000),
        })
      }
      if (!upload.ok) {
        respectRetryAfter(upload)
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
    } finally {
      await unlink(snapshot).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      await rmdir(directory)
    }
  }

  function respectRetryAfter(response: Response) {
    if (response.status !== 429 && response.status !== 503) return
    const header = response.headers.get('retry-after')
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
