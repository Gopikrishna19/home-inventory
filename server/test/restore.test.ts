import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { createRecoveryApp } from '../src/recovery.ts'
import { createDatabase, restoreDatabase } from '../src/restore.ts'
import { prepareStartup } from '../src/startup.ts'
import { adminPassword, signInAdmin } from './passkey.ts'

const headers = { host: 'home.test', origin: 'https://home.test' }
const driveScope = 'https://www.googleapis.com/auth/drive.file'

test('full recovery reconnects Google and restores a validated database without overwriting existing files', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-restore-test-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const source = join(directory, 'source')
  const target = join(directory, 'target')
  mkdirSync(source)
  mkdirSync(target)
  const sourceUrl = `file:${join(source, 'home-inventory.db')}`
  const targetUrl = `file:${join(target, 'home-inventory.db')}`
  await createDatabase(sourceUrl)
  const original = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: sourceUrl }) })
  await original.cabinet.create({ data: { name: 'Recovered cabinet' } })
  await original.$disconnect()
  const snapshot = readFileSync(join(source, 'home-inventory.db'))
  let mode = 'success'
  let downloads = 0
  const googleFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'oauth2.googleapis.com') {
      if (new URLSearchParams(String(init?.body)).get('grant_type') === 'authorization_code') {
        return Response.json({ refresh_token: 'refresh-token', scope: driveScope })
      }
      return Response.json({ access_token: 'access-token', scope: driveScope })
    }
    if (url.pathname === '/drive/v3/about') return Response.json({ user: { emailAddress: 'person@example.test' } })
    if (url.pathname === '/drive/v3/files') {
      if (mode === 'offline') throw new Error('Offline')
      if (mode === 'missing') return Response.json({ files: [] })
      if (mode === 'duplicate') return Response.json({ files: [{ id: 'one' }, { id: 'two' }] })
      return Response.json({ files: [{ id: 'backup', modifiedTime: '2025-01-01T00:00:00Z' }] })
    }
    assert.equal(url.pathname, '/drive/v3/files/backup')
    assert.equal(url.searchParams.get('alt'), 'media')
    downloads += 1
    if (mode === 'invalid') return new Response('not a database')
    if (mode === 'corrupt') return new Response(new Uint8Array(Buffer.concat([Buffer.from('SQLite format 3\0'), Buffer.alloc(512)])))
    return new Response(new Uint8Array(snapshot))
  }
  const app = createRecoveryApp(targetUrl, adminPassword, null, googleFetch)
  context.after(async () => app.close())
  assert.equal((await app.inject({ url: '/api/admin/google', headers })).statusCode, 401)
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/recovery/restore', headers })).statusCode, 401)
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  assert.equal((await app.inject({ method: 'PUT', url: '/api/admin/google', headers: adminHeaders, payload: {
    clientId: 'client-id', clientSecret: 'client-secret',
  } })).statusCode, 204)
  const connect = await app.inject({ method: 'POST', url: '/api/admin/google/connect', headers: adminHeaders })
  const state = new URL(connect.json<{ url: string }>().url).searchParams.get('state')
  assert.ok(state)
  assert.match((await app.inject({ url: `/api/google/callback?state=${state}&code=code`, headers: { host: 'home.test' } })).headers.location ?? '', /google=connected/)
  for (const failure of ['offline', 'missing', 'duplicate', 'invalid', 'corrupt']) {
    mode = failure
    const result = await app.inject({ method: 'POST', url: '/api/admin/recovery/restore', headers: adminHeaders })
    assert.ok(result.statusCode >= 400, failure)
    assert.equal(existsSync(join(target, 'home-inventory.db')), false)
  }
  mode = 'success'
  writeFileSync(join(target, 'home-inventory.db-wal'), 'preserve')
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/recovery/restore', headers: adminHeaders })).statusCode, 409)
  assert.equal(readFileSync(join(target, 'home-inventory.db-wal'), 'utf8'), 'preserve')
  rmSync(join(target, 'home-inventory.db-wal'))
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/recovery/restore', headers: { ...adminHeaders, origin: 'https://evil.test' } })).statusCode, 400)
  const restored = await app.inject({ method: 'POST', url: '/api/admin/recovery/restore', headers: adminHeaders })
  assert.equal(restored.statusCode, 200, restored.body)
  assert.equal(restored.json<{ restartRequired: boolean }>().restartRequired, true)
  assert.ok(downloads >= 2)
  const recovered = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: targetUrl }) })
  assert.equal((await recovered.cabinet.findFirstOrThrow()).name, 'Recovered cabinet')
  const backupState = await recovered.backupState.findUniqueOrThrow({ where: { id: 1 } })
  assert.equal(backupState.uploadedRevision, backupState.revision)
  assert.equal(backupState.clientId, 'client-id')
  await recovered.$disconnect()
  await assert.rejects(restoreDatabase(targetUrl, googleFetch), /already exists/)
  assert.equal((await app.inject({ method: 'POST', url: '/api/admin/recovery/new', headers: adminHeaders })).statusCode, 409)

  const automatic = join(directory, 'automatic')
  mkdirSync(automatic)
  const automaticUrl = `file:${join(automatic, 'home-inventory.db')}`
  writeFileSync(join(automatic, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }))
  mode = 'offline'
  assert.equal((await prepareStartup(automaticUrl, googleFetch)).ready, false)
  assert.equal(existsSync(join(automatic, 'home-inventory.db')), false)
  mode = 'success'
  assert.equal((await prepareStartup(automaticUrl, googleFetch)).ready, true)
  const automaticDatabase = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: automaticUrl }) })
  assert.equal((await automaticDatabase.cabinet.findFirstOrThrow()).name, 'Recovered cabinet')
  await automaticDatabase.$disconnect()

  const race = join(directory, 'race')
  mkdirSync(race)
  const racePath = join(race, 'home-inventory.db')
  const raceUrl = `file:${racePath}`
  writeFileSync(join(race, 'google-credentials.json'), JSON.stringify({
    clientId: 'client-id', clientSecret: 'client-secret', refreshToken: 'refresh-token', account: 'person@example.test',
  }))
  const racingFetch: typeof fetch = async (input, init) => {
    if (String(input).includes('alt=media')) writeFileSync(racePath, 'concurrent database')
    return googleFetch(input, init)
  }
  const raced = await prepareStartup(raceUrl, racingFetch)
  assert.equal(raced.ready, false)
  assert.match(raced.initialError ?? '', /already exists/)
  assert.equal(readFileSync(racePath, 'utf8'), 'concurrent database')
})

test('recovery restores an uploaded database and rejects invalid ones', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-upload-recovery-test-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const sourcePath = join(directory, 'source.db')
  await createDatabase(`file:${sourcePath}`)
  const source = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${sourcePath}` }) })
  await source.cabinet.create({ data: { name: 'Uploaded cabinet' } })
  await source.$disconnect()
  const targetPath = join(directory, 'home-inventory.db')
  const app = createRecoveryApp(`file:${targetPath}`, adminPassword, null)
  context.after(async () => app.close())
  const upload = (requestHeaders: Record<string, string>, payload: Buffer) => app.inject({
    method: 'POST', url: '/api/admin/recovery/upload',
    headers: { ...requestHeaders, 'content-type': 'application/vnd.sqlite3' }, payload,
  })

  assert.equal((await upload(headers, readFileSync(sourcePath))).statusCode, 401)
  const adminHeaders = { ...headers, cookie: await signInAdmin(app) }
  assert.equal((await upload(adminHeaders, Buffer.from('not a database'))).statusCode, 422)
  assert.equal(existsSync(targetPath), false)
  const restored = await upload(adminHeaders, readFileSync(sourcePath))
  assert.equal(restored.statusCode, 200, restored.body)
  const recovered = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${targetPath}` }) })
  assert.equal((await recovered.cabinet.findFirstOrThrow()).name, 'Uploaded cabinet')
  await recovered.$disconnect()
})

test('migrations do not create a missing database outside the explicit setup path', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-migrate-test-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const path = join(directory, 'home-inventory.db')
  const databaseUrl = `file:${path}`
  const migration = spawnSync('npm', ['run', 'db:migrate', '--silent'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, encoding: 'utf8',
  })

  assert.notEqual(migration.status, 0)
  assert.equal(existsSync(path), false)
  await createDatabase(databaseUrl)
  assert.ok(existsSync(path))
  execFileSync('npm', ['run', 'db:migrate', '--silent'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
})

test('setup and startup use the same path for database names containing spaces and percent signs', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-path-test-'))
  context.after(() => rmSync(directory, { recursive: true, force: true }))
  const nested = join(directory, 'location 100%')
  mkdirSync(nested)
  const path = join(nested, 'inventory 100%.db')
  const databaseUrl = `file:${path}`
  await createDatabase(databaseUrl)
  assert.equal((await prepareStartup(databaseUrl)).ready, true)
  assert.ok(existsSync(path))
})
