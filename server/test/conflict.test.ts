import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { createApp } from '../src/app.ts'
import { createBackup } from '../src/backup.ts'
import { createDatabase } from '../src/restore.ts'
import { adminPassword, signInAdmin } from './passkey.ts'

const headers = { host: 'home.test', origin: 'https://home.test' }
const firstTime = '2025-01-01T00:00:00.000Z'
const secondTime = '2025-01-02T00:00:00.000Z'
const credentials = { clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test' }

async function waitFor(predicate: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (await predicate()) return
    await sleep(10)
  }
  throw new Error('Timed out waiting for the expected state.')
}

test('newer Drive metadata blocks automatic uploads until a specific overwrite is confirmed', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-conflict-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  await createDatabase(databaseUrl)
  writeFileSync(join(directory, 'google-credentials.json'), JSON.stringify(credentials))
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  await prisma.backupState.update({
    where: { id: 1 },
    data: { clientId: credentials.clientId, account: credentials.account, driveFileId: 'drive-id', driveModifiedAt: firstTime, uploadedRevision: 1 },
  })
  let modifiedTime = secondTime
  let uploads = 0
  let offline = false
  const googleFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (offline) throw new Error('Offline')
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'drive-id', modifiedTime }] })
    uploads += 1
    modifiedTime = '2025-01-03T00:00:00.000Z'
    return Response.json({ id: 'drive-id', modifiedTime })
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  const backup = createBackup(prisma, databaseUrl, googleFetch, app.log, { delayMs: 40 })
  context.after(async () => {
    await backup.stop()
    await app.close()
    await prisma.$disconnect()
    rmSync(directory, { recursive: true, force: true })
  })
  backup.start()
  await waitFor(async () => (await backup.status()).syncState === 'conflict')
  assert.equal((await backup.status()).pending, false)
  await prisma.cabinet.create({ data: { name: 'Local' } })
  await sleep(100)
  assert.equal(uploads, 0)
  await assert.rejects(backup.manualBackup(), /changed or its history is unknown/)
  await backup.stop()
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  const wrong = await app.inject({
    method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders,
    payload: { override: { fileId: 'drive-id', modifiedTime: firstTime } },
  })
  assert.equal(wrong.statusCode, 409)
  assert.equal(uploads, 0)
  const confirmed = await app.inject({
    method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders,
    payload: { override: { fileId: 'drive-id', modifiedTime: secondTime } },
  })
  assert.equal(confirmed.statusCode, 200, confirmed.body)
  assert.equal(uploads, 1)
  assert.equal(confirmed.json<{ syncState: string }>().syncState, 'ready')
  assert.equal((await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })).driveModifiedAt, modifiedTime)
  offline = true
  const checked = await app.inject({ method: 'POST', url: '/api/admin/backup/check', headers: adminHeaders })
  assert.equal(checked.json<{ syncState: string }>().syncState, 'unavailable')
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/backup/now', headers: adminHeaders })).statusCode, 502)
  assert.equal(uploads, 1)
})

test('restoring an existing database drains requests and preserves the previous inventory', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-replace-test-'))
  const localDirectory = join(directory, 'local')
  const remoteDirectory = join(directory, 'remote')
  mkdirSync(localDirectory)
  mkdirSync(remoteDirectory)
  const databaseUrl = `file:${join(localDirectory, 'test.db')}`
  const remoteUrl = `file:${join(remoteDirectory, 'test.db')}`
  await createDatabase(databaseUrl)
  await createDatabase(remoteUrl)
  const local = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  const remote = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: remoteUrl }) })
  await local.cabinet.create({ data: { name: 'Before restore' } })
  await remote.cabinet.create({ data: { name: 'From Drive' } })
  await local.$disconnect()
  await remote.$disconnect()
  const content = readFileSync(join(remoteDirectory, 'test.db'))
  writeFileSync(join(localDirectory, 'google-credentials.json'), JSON.stringify(credentials))
  let corrupt = false
  let remoteTime = secondTime
  let changeDuringDownload = false
  const googleFetch: typeof fetch = async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') return Response.json({ access_token: 'access-token' })
    if (url.pathname === '/drive/v3/files') return Response.json({ files: [{ id: 'drive-id', modifiedTime: remoteTime }] })
    if (corrupt) return new Response('not a database')
    if (changeDuringDownload) remoteTime = '2025-01-03T00:00:00.000Z'
    return new Response(new Uint8Array(content))
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  let release: (() => void) | undefined
  let started: (() => void) | undefined
  const requestStarted = new Promise<void>((resolve) => { started = resolve })
  const requestReleased = new Promise<void>((resolve) => { release = resolve })
  app.get('/api/admin/slow', async () => {
    started?.()
    await requestReleased
    return { finished: true }
  })
  context.after(async () => {
    release?.()
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  await waitFor(async () => (await app.inject({ url: '/api/admin/backup', headers: adminHeaders })).json<{ syncState: string }>().syncState === 'conflict')
  const wrong = await app.inject({
    method: 'POST', url: '/api/admin/backup/restore', headers: adminHeaders,
    payload: { id: 'drive-id', modifiedTime: firstTime },
  })
  assert.equal(wrong.statusCode, 409)
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/backup/restore', headers, payload: { id: 'drive-id', modifiedTime: secondTime } })).statusCode, 401)
  corrupt = true
  const invalid = await app.inject({
    method: 'POST', url: '/api/admin/backup/restore', headers: adminHeaders,
    payload: { id: 'drive-id', modifiedTime: secondTime },
  })
  assert.equal(invalid.statusCode, 422)
  corrupt = false
  changeDuringDownload = true
  const changed = await app.inject({
    method: 'POST', url: '/api/admin/backup/restore', headers: adminHeaders,
    payload: { id: 'drive-id', modifiedTime: secondTime },
  })
  assert.equal(changed.statusCode, 409)
  changeDuringDownload = false
  remoteTime = secondTime
  const unchanged = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  assert.equal((await unchanged.cabinet.findFirstOrThrow()).name, 'Before restore')
  await unchanged.$disconnect()

  const slow = app.inject({ url: '/api/admin/slow', headers: adminHeaders })
  await requestStarted
  const restoring = app.inject({
    method: 'POST', url: '/api/admin/backup/restore', headers: adminHeaders,
    payload: { id: 'drive-id', modifiedTime: secondTime },
  })
  await waitFor(async () => (await app.inject({ url: '/api/session', headers })).statusCode === 503)
  release?.()
  assert.equal((await slow).statusCode, 200)
  const result = await restoring
  assert.equal(result.statusCode, 204, result.body)

  const restored = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  assert.equal((await restored.cabinet.findFirstOrThrow()).name, 'From Drive')
  const state = await restored.backupState.findUniqueOrThrow({ where: { id: 1 } })
  assert.equal(state.driveModifiedAt, secondTime)
  await restored.$disconnect()
  const previousFile = readdirSync(localDirectory).find((file) => file.includes('-before-restore-'))
  assert.ok(previousFile)
  const previous = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${join(localDirectory, previousFile)}` }) })
  assert.equal((await previous.cabinet.findFirstOrThrow()).name, 'Before restore')
  await previous.$disconnect()
  assert.equal((await app.inject({ url: '/api/session', headers })).statusCode, 200)
})
