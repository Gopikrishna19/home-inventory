import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createApp } from '../src/app.ts'
import { adminPassword, cookieFrom, createPasskey, signInAdmin } from './passkey.ts'

async function startApp(context: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-auth-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
  const app = createApp(databaseUrl, adminPassword)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  return app
}

test('people get in only while the admin approves them', async (context) => {
  const app = await startApp(context)
  const passkey = createPasskey(app)
  const readCabinets = async (cookie: string) => (await app.inject({ url: '/api/cabinets', headers: { cookie } })).statusCode

  assert.equal((await passkey.signIn()).statusCode, 404)
  assert.equal((await passkey.register(' Sam ')).statusCode, 201)
  const pending = await passkey.signIn()
  assert.deepEqual(pending.json(), { status: 'pending' })
  assert.equal(pending.headers['set-cookie'], undefined)

  const admin = await signInAdmin(app)
  assert.equal(await readCabinets(admin), 401)
  const users = async () => (await app.inject({ url: '/api/admin/users', headers: { cookie: admin } })).json<Array<{ id: string; name: string; status: string }>>()
  const [{ id, name }] = await users()
  assert.equal(name, 'Sam')
  const setStatus = (status: string) => app.inject({ method: 'PATCH', url: `/api/admin/users/${id}`, headers: { cookie: admin }, payload: { status } })

  await setStatus('rejected')
  assert.deepEqual((await passkey.signIn()).json(), { status: 'rejected' })
  assert.equal((await users())[0].status, 'pending')

  await setStatus('approved')
  const approved = await passkey.signIn()
  assert.match(String(approved.headers['set-cookie']), /HttpOnly; SameSite=Strict; Secure/)
  const cookie = cookieFrom(approved)
  assert.equal(await readCabinets(cookie), 200)
  assert.equal((await app.inject({ url: '/api/session', headers: { cookie } })).json<{ userName: string }>().userName, 'Sam')
  assert.equal((await app.inject({ url: '/api/admin/users', headers: { cookie } })).statusCode, 401)
  assert.equal((await app.inject({ url: '/api/admin/users', headers: { cookie: cookie.replace('user=', 'admin=') } })).statusCode, 401)

  await setStatus('rejected')
  assert.equal(await readCabinets(cookie), 401)
})

test('passkey responses must be fresh, verified, and from this site', async (context) => {
  const app = await startApp(context)
  const passkey = createPasskey(app)
  await passkey.register('Sam')
  const login = async (payload: object, origin = 'https://home.test') => (await app.inject({
    method: 'POST', url: '/api/auth/login', headers: { host: 'home.test', origin }, payload,
  })).statusCode

  const used = await passkey.assertion()
  assert.equal(await login(used), 200)
  assert.equal(await login(used), 400)
  assert.equal(await login(await passkey.assertion(0x01)), 400)
  assert.equal(await login(await passkey.assertion(), 'https://evil.test'), 400)
  const forged = await passkey.assertion()
  const other = await passkey.assertion()
  assert.equal(await login({ ...forged, response: { ...forged.response, signature: other.response.signature } }), 400)
})

test('the master password protects settings and locks after repeated failures', async (context) => {
  const app = await startApp(context)
  const save = (headers: Record<string, string>) => app.inject({ method: 'PUT', url: '/api/admin/settings', headers, payload: { homeName: ' Lake House ' } })
  assert.equal((await save({})).statusCode, 401)
  assert.equal((await save({ cookie: await signInAdmin(app) })).statusCode, 200)
  assert.equal((await app.inject({ url: '/api/session' })).json<{ homeName: string }>().homeName, 'Lake House')

  const attempt = async (password: string) => (await app.inject({ method: 'POST', url: '/api/admin/login', payload: { password } })).statusCode
  for (let count = 0; count < 5; count += 1) assert.equal(await attempt('wrong'), 401)
  assert.equal(await attempt(adminPassword), 429)
})
