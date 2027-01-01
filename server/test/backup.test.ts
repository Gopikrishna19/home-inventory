import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { request as httpRequest } from 'node:http'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { createApp } from '../src/app.ts'
import { createBackup } from '../src/backup.ts'
import { createDatabase } from '../src/restore.ts'
import { adminPassword, signInAdmin } from './passkey.ts'

const headers = { host: 'home.test', origin: 'https://home.test' }

test('manual restore validates the uploaded schema and preserves the previous inventory', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-upload-test-'))
  const localUrl = `file:${join(directory, 'local.db')}`
  const uploadUrl = `file:${join(directory, 'upload.db')}`
  await createDatabase(localUrl)
  await createDatabase(uploadUrl)
  const local = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: localUrl }) })
  const uploaded = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: uploadUrl }) })
  await local.cabinet.create({ data: { name: 'Local cabinet' } })
  await uploaded.cabinet.create({ data: { name: 'Uploaded cabinet' } })
  await local.$disconnect()
  await uploaded.$disconnect()
  const contents = readFileSync(join(directory, 'upload.db'))
  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }))
  const googleFetch: typeof fetch = async (input) => {
    if (new URL(String(input)).hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    return Response.json({ files: [{ id: 'existing', modifiedTime: '2025-01-01T00:00:00Z' }] })
  }
  const app = createApp(localUrl, adminPassword, googleFetch)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const adminHeaders = { ...headers, cookie: await signInAdmin(app), 'content-type': 'application/vnd.sqlite3' }
  const send = (url: string, payload: Buffer, requestHeaders = adminHeaders) => app.inject({ method: 'POST', url, headers: requestHeaders, payload })
  const settingHeaders = { ...headers, cookie: adminHeaders.cookie }
  const setLimit = (uploadLimitMiB: number, requestHeaders = settingHeaders) => app.inject({
    method: 'PUT', url: '/api/admin/backup/upload-limit', headers: requestHeaders, payload: { uploadLimitMiB },
  })
  assert.equal((await app.inject({ url: '/api/admin/backup', headers: settingHeaders })).json<{ uploadLimitMiB: number }>().uploadLimitMiB, 128)
  assert.equal((await setLimit(2, headers)).statusCode, 401)
  assert.equal((await setLimit(2, { ...settingHeaders, origin: 'https://other.test' })).statusCode, 400)
  for (const limit of [0, 1025, 1.5]) assert.equal((await setLimit(limit)).statusCode, 400)
  assert.equal((await setLimit(1024)).json<{ uploadLimitMiB: number }>().uploadLimitMiB, 1024)
  assert.equal((await setLimit(1)).json<{ uploadLimitMiB: number }>().uploadLimitMiB, 1)
  for (const url of ['/api/admin/backup/upload/validate', '/api/admin/backup/upload']) {
    assert.equal((await send(url, Buffer.alloc(1024 * 1024 + 1))).statusCode, 413)
    const streamed = await app.inject({
      method: 'POST', url, headers: { ...adminHeaders, 'transfer-encoding': 'chunked' },
      payload: Readable.from([Buffer.alloc(600_000), Buffer.alloc(500_000)]),
    })
    assert.equal(streamed.statusCode, 413, streamed.body)
    assert.equal((await send(url, Buffer.alloc(1024 * 1024))).statusCode, 422)
  }
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const streamedStatus = await new Promise<number>((resolve, reject) => {
    const request = httpRequest(`${address}/api/admin/backup/upload/validate`, {
      method: 'POST', headers: adminHeaders,
    }, (response) => {
      response.resume()
      response.on('end', () => resolve(response.statusCode ?? 0))
    })
    request.on('error', reject)
    request.write(Buffer.alloc(600_000))
    request.end(Buffer.alloc(500_000))
  })
  assert.equal(streamedStatus, 413)
  assert.equal((await setLimit(33)).statusCode, 200)
  assert.equal((await send('/api/admin/backup/upload/validate', Buffer.alloc(32 * 1024 * 1024 + 1))).statusCode, 422)
  assert.equal((await send('/api/admin/backup/upload', contents, { ...headers, 'content-type': 'application/vnd.sqlite3' })).statusCode, 401)
  assert.equal((await send('/api/admin/backup/upload/validate', Buffer.from('not sqlite'))).statusCode, 422)
  assert.equal((await send('/api/admin/backup/upload/validate', contents)).statusCode, 204)
  const olderPath = join(directory, 'older.db')
  writeFileSync(olderPath, contents)
  const older = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${olderPath}` }) })
  await older.$executeRawUnsafe('ALTER TABLE "BackupState" DROP COLUMN "uploadLimitMiB"')
  await older.$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${'20270101110000_backup_upload_limit'}`
  await older.$disconnect()
  assert.equal((await send('/api/admin/backup/upload/validate', readFileSync(olderPath))).statusCode, 204)

  await uploaded.$executeRawUnsafe('ALTER TABLE "Door" ADD COLUMN unexpected TEXT')
  await uploaded.$disconnect()
  const changed = readFileSync(join(directory, 'upload.db'))
  assert.equal((await send('/api/admin/backup/upload/validate', changed)).statusCode, 422)
  assert.equal((await send('/api/admin/backup/upload', changed)).statusCode, 422)
  const before = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: localUrl }) })
  assert.equal((await before.cabinet.findFirstOrThrow()).name, 'Local cabinet')
  await before.$disconnect()

  const restored = await send('/api/admin/backup/upload', contents)
  assert.equal(restored.statusCode, 204, restored.body)
  const current = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: localUrl }) })
  assert.equal((await current.cabinet.findFirstOrThrow()).name, 'Uploaded cabinet')
  const state = await current.backupState.findUniqueOrThrow({ where: { id: 1 } })
  assert.equal(state.driveFileId, null)
  assert.equal(state.driveModifiedAt, null)
  assert.equal(state.uploadLimitMiB, 128)
  await current.$disconnect()
  let syncState = ''
  for (let attempt = 0; attempt < 50 && syncState !== 'conflict'; attempt += 1) {
    syncState = (await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json<{ syncState: string }>().syncState
    if (syncState !== 'conflict') await sleep(20)
  }
  assert.equal(syncState, 'conflict')
  const previousFile = readdirSync(directory).find((file) => file.includes('-before-restore-'))
  assert.ok(previousFile)
  const previous = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${join(directory, previousFile)}` }) })
  assert.equal((await previous.cabinet.findFirstOrThrow()).name, 'Local cabinet')
  await previous.$disconnect()
})

test('backups are consistent, survive changes in flight, and update a moved Drive file', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-backup-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }), { mode: 0o600 })
  let uploadedFileId: string | null = null
  let uploadedContent = Buffer.alloc(0)
  let uploads = 0
  let modifiedTime = '2025-01-01T00:00:00.000Z'
  let failureStatus = 0
  let startedUpload: (() => void) | undefined
  let resumeUpload: Promise<void> | undefined
  const googleFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') {
      assert.equal(url.searchParams.get('spaces'), 'drive')
      assert.match(url.searchParams.get('q') ?? '', /appProperties/)
      assert.doesNotMatch(url.searchParams.get('q') ?? '', /parents|name\s*=/)
      return Response.json({ files: uploadedFileId ? [{ id: uploadedFileId, modifiedTime }] : [] })
    }
    if (failureStatus) return new Response('unavailable', { status: failureStatus, headers: { 'retry-after': '1' } })
    uploads += 1
    modifiedTime = new Date(Date.UTC(2025, 0, 1, 0, 0, uploads)).toISOString()
    assert.ok(Buffer.isBuffer(init?.body))
    const body = init.body
    if (init.method === 'POST') {
      assert.equal(uploadedFileId, null)
      assert.match(body.toString('utf8', 0, body.indexOf('SQLite format 3')), /home-nfc-inventory/)
      assert.match(body.toString('utf8', 0, body.indexOf('SQLite format 3')), /"name":"home-inventory\.db"/)
      const start = body.indexOf(Buffer.from('SQLite format 3\0'))
      const boundary = new Headers(init.headers).get('content-type')?.split('boundary=')[1]
      assert.ok(boundary)
      const end = body.lastIndexOf(Buffer.from(`\r\n--${boundary}--`))
      assert.ok(start >= 0 && end > start)
      uploadedContent = Buffer.from(body.subarray(start, end))
      uploadedFileId = 'drive-file-id'
    } else {
      assert.equal(init.method, 'PATCH')
      assert.equal(url.pathname, '/upload/drive/v3/files/drive-file-id')
      uploadedContent = Buffer.from(body)
    }
    startedUpload?.()
    if (resumeUpload) await resumeUpload
    return Response.json({ id: uploadedFileId, modifiedTime })
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  context.after(async () => {
    await app.close()
    await prisma.$disconnect()
    rmSync(directory, { recursive: true, force: true })
  })
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  assert.equal((await app.inject({ url: '/api/admin/backup' })).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/admin/backup/download' })).statusCode, 401)
  await prisma.cabinet.create({ data: { name: 'Before backup' } })

  let releaseUpload: (() => void) | undefined
  resumeUpload = new Promise<void>((resolve) => { releaseUpload = resolve })
  const uploadStarted = new Promise<void>((resolve) => { startedUpload = resolve })
  const firstBackup = app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })
  await uploadStarted
  await prisma.cabinet.create({ data: { name: 'During backup' } })
  releaseUpload?.()
  assert.equal((await firstBackup).statusCode, 200)
  let state = (await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json<{ pending: boolean; lastSuccessAt: string }>()
  assert.equal(state.pending, true)
  assert.ok(state.lastSuccessAt)
  const readSnapshot = async (content: Buffer = uploadedContent) => {
    const snapshotUrl = `file:${join(directory, 'restored.db')}`
    writeFileSync(join(directory, 'restored.db'), content)
    const restored = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: snapshotUrl }) })
    try {
      const integrity = await restored.$queryRawUnsafe<Array<{ integrity_check: string }>>('PRAGMA integrity_check')
      assert.equal(integrity[0].integrity_check, 'ok')
      return (await restored.cabinet.findMany({ orderBy: { name: 'asc' } })).map((cabinet) => cabinet.name)
    } finally {
      await restored.$disconnect()
    }
  }
  const databaseDownload = await app.inject({ url: '/api/admin/backup/download', headers: adminHeaders })
  assert.equal(databaseDownload.statusCode, 200)
  assert.equal(databaseDownload.headers['cache-control'], 'no-store')
  assert.equal(databaseDownload.headers['content-type'], 'application/vnd.sqlite3')
  assert.equal(databaseDownload.headers['content-disposition'], 'attachment; filename="home-inventory.db"')
  assert.deepEqual(await readSnapshot(databaseDownload.rawPayload), ['Before backup', 'During backup'])
  assert.deepEqual(await readSnapshot(), ['Before backup'])

  // The fake Drive search returns the same ID regardless of its parent folder.
  startedUpload = undefined
  resumeUpload = undefined
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })).statusCode, 200)
  assert.equal(uploads, 2)
  assert.deepEqual(await readSnapshot(), ['Before backup', 'During backup'])
  state = (await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json()
  assert.equal(state.pending, false)

  await prisma.cabinet.create({ data: { name: 'After failure' } })
  failureStatus = 429
  const failed = await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })
  assert.equal(failed.statusCode, 502)
  const failedState = (await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json<{ pending: boolean; lastError: string }>()
  assert.equal(failedState.pending, true)
  assert.match(failedState.lastError, /429/)
  failureStatus = 0
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })).statusCode, 429)
  await sleep(1050)
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })).statusCode, 200)
  assert.deepEqual(await readSnapshot(), ['After failure', 'Before backup', 'During backup'])
})

test('backup settings and ambiguous Drive files are handled safely', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-backup-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })

  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }), { mode: 0o600 })
  let uploadCount = 0
  const googleFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'one' }, { id: 'two' }] })
    uploadCount += 1
    return Response.json({})
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  const disabled = await app.inject({ method: 'PUT', url: '/api/admin/backup', headers: adminHeaders, payload: { enabled: false } })
  assert.equal(disabled.json<{ enabled: boolean }>().enabled, false)
  const result = await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })
  assert.equal(result.statusCode, 409)
  assert.match(result.json<{ message: string }>().message, /More than one backup file/)
  assert.equal(uploadCount, 0)
  assert.equal((await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json<{ pending: boolean }>().pending, true)
})

test('a new inventory does not overwrite an existing unassociated Drive backup', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-backup-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }))
  let uploaded = false
  const googleFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'existing', modifiedTime: '2025-01-01T00:00:00Z' }] })
    uploaded = true
    return Response.json({})
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const cookie = await signInAdmin(app)
  const result = await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: { ...headers, cookie } })
  assert.equal(result.statusCode, 409)
  assert.match(result.json<{ message: string }>().message, /history is unknown/)
  assert.equal(uploaded, false)
})

test('automatic backup coalesces changes, retries failures, and resumes after restart', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-backup-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }), { mode: 0o600 })
  let attempts = 0
  let uploadedFileId: string | null = null
  let modifiedTime = '2025-01-01T00:00:00.000Z'
  const googleFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: uploadedFileId ? [{ id: uploadedFileId, modifiedTime }] : [] })
    attempts += 1
    if (attempts === 1) return new Response('unavailable', { status: 503 })
    uploadedFileId = 'drive-file-id'
    modifiedTime = new Date(Date.UTC(2025, 0, 1, 0, 0, attempts)).toISOString()
    return Response.json({ id: uploadedFileId, modifiedTime })
  }
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  let service = createBackup(prisma, databaseUrl, googleFetch, app.log, { delayMs: 40 })
  context.after(async () => {
    await service.stop()
    await app.close()
    await prisma.$disconnect()
    rmSync(directory, { recursive: true, force: true })
  })
  const waitUntil = async (predicate: () => Promise<boolean>) => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      if (await predicate()) return
      await sleep(10)
    }
    throw new Error('Timed out waiting for backup state.')
  }
  await prisma.cabinet.create({ data: { name: 'First' } })
  service.schedule()
  await prisma.cabinet.create({ data: { name: 'Second' } })
  service.schedule()
  await waitUntil(async () => Boolean((await service.status()).lastError))
  assert.equal(attempts, 1)
  assert.equal((await service.status()).pending, true)
  await waitUntil(async () => !(await service.status()).pending)
  assert.equal(attempts, 2)

  await prisma.cabinet.create({ data: { name: 'Pending after restart' } })
  service.schedule()
  await service.stop()
  assert.equal((await service.status()).pending, true)

  service.start()
  await waitUntil(async () => !(await service.status()).pending)
  assert.equal(attempts, 3)

  await prisma.cabinet.create({ data: { name: 'Pending after service replacement' } })
  service.schedule()
  await service.stop()
  service = createBackup(prisma, databaseUrl, googleFetch, app.log, { delayMs: 40 })
  service.schedule()
  await waitUntil(async () => !(await service.status()).pending)
  assert.equal(attempts, 4)
  assert.equal((await service.status()).lastError, null)
})
