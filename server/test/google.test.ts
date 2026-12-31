import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../src/app.ts'
import { adminPassword, signInAdmin } from './passkey.ts'

const origin = 'https://home.test'
const headers = { host: 'home.test', origin }
const driveScope = 'https://www.googleapis.com/auth/drive.file'

test('Google connection is admin-only, verifies Drive access, and persists without exposing secrets', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-google-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  const calls: Array<{ url: string; body: string }> = []
  const googleFetch: typeof fetch = async (input, init) => {
    const url = String(input)
    calls.push({ url, body: String(init?.body ?? '') })
    if (url.includes('/token')) {
      const body = new URLSearchParams(String(init?.body))
      if (body.get('grant_type') === 'authorization_code') {
        return Response.json({ refresh_token: 'refresh-secret', scope: driveScope })
      }
      return Response.json({ access_token: 'access-secret', scope: driveScope })
    }
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer access-secret')
    return Response.json({ user: { emailAddress: 'person@example.test' } })
  }
  const app = createApp(databaseUrl, adminPassword, googleFetch)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const credentials = { clientId: 'client-id', clientSecret: 'client-secret' }
  assert.equal((await app.inject({ url: '/api/admin/google' })).statusCode, 401)
  assert.equal((await app.inject({ method: 'PUT', url: '/api/admin/google', headers, payload: credentials })).statusCode, 401)
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  const save = await app.inject({ method: 'PUT', url: '/api/admin/google', headers: adminHeaders, payload: credentials })
  assert.equal(save.statusCode, 204)
  const file = join(directory, 'google-credentials.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const status = await app.inject({ url: '/api/admin/google', headers: adminHeaders })
  assert.deepEqual(status.json(), { configured: true, connected: false, clientId: 'client-id', account: null })
  assert.doesNotMatch(status.body, /client-secret|refresh-secret/)

  const connect = await app.inject({ method: 'POST', url: '/api/admin/google/connect', headers: adminHeaders })
  const authorizationUrl = new URL(connect.json<{ url: string }>().url)
  assert.equal(authorizationUrl.searchParams.get('redirect_uri'), `${origin}/api/google/callback`)
  assert.equal(authorizationUrl.searchParams.get('scope'), driveScope)
  const state = authorizationUrl.searchParams.get('state')
  assert.ok(state)
  const callbackUrl = `/api/google/callback?state=${encodeURIComponent(state)}&code=authorization-code`
  const callback = await app.inject({ url: callbackUrl, headers: { host: 'home.test' } })
  assert.equal(callback.headers.location, `${origin}/#/admin?google=connected`)
  assert.equal(callback.headers['cache-control'], 'no-store')
  assert.equal((await app.inject({ url: callbackUrl, headers })).statusCode, 400)
  assert.equal(calls.length, 3)
  assert.equal(new URLSearchParams(calls[0].body).get('redirect_uri'), `${origin}/api/google/callback`)
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).refreshToken, 'refresh-secret')
  assert.deepEqual((await app.inject({ url: '/api/admin/google', headers: adminHeaders })).json(), {
    configured: true, connected: true, clientId: 'client-id', account: 'person@example.test',
  })
  const restarted = createApp(databaseUrl, adminPassword, googleFetch)
  const newCookie = await signInAdmin(restarted)
  assert.deepEqual((await restarted.inject({ url: '/api/admin/google', headers: { ...headers, cookie: newCookie } })).json(), {
    configured: true, connected: true, clientId: 'client-id', account: 'person@example.test',
  })
  await restarted.close()
  assert.equal((await app.inject({ method: 'DELETE', url: '/api/admin/google', headers: adminHeaders })).statusCode, 204)
  assert.deepEqual((await app.inject({ url: '/api/admin/google', headers: adminHeaders })).json(), {
    configured: false, connected: false, clientId: '', account: null,
  })
})

test('Google callbacks reject invalid or cancelled requests without storing tokens', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-google-test-'))
  let permittedScope = false
  const googleFetch: typeof fetch = async () => Response.json({
    refresh_token: 'refresh-secret', scope: permittedScope ? driveScope : 'another-scope',
  })
  const app = createApp(`file:${join(directory, 'test.db')}`, adminPassword, googleFetch)
  context.after(async () => {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const cookie = await signInAdmin(app)
  const adminHeaders = { ...headers, cookie }
  const credentials = { clientId: 'client-id', clientSecret: 'client-secret' }
  assert.equal((await app.inject({ method: 'PUT', url: '/api/admin/google', headers: { ...adminHeaders, origin: 'https://evil.test' }, payload: credentials })).statusCode, 400)
  await app.inject({ method: 'PUT', url: '/api/admin/google', headers: adminHeaders, payload: credentials })
  const newState = async () => {
    const response = await app.inject({ method: 'POST', url: '/api/admin/google/connect', headers: adminHeaders })
    return new URL(response.json<{ url: string }>().url).searchParams.get('state')
  }
  assert.equal((await app.inject({ url: '/api/google/callback?state=unknown&code=code', headers })).statusCode, 400)
  const state = await newState()
  assert.ok(state)
  const callback = await app.inject({ url: `/api/google/callback?state=${state}&code=code`, headers: { host: 'home.test' } })
  assert.equal(callback.headers.location, `${origin}/#/admin?google=failed`)
  assert.equal(JSON.parse(readFileSync(join(directory, 'google-credentials.json'), 'utf8')).refreshToken, undefined)
  const replacedState = await newState()
  await app.inject({ method: 'PUT', url: '/api/admin/google', headers: adminHeaders, payload: credentials })
  assert.equal((await app.inject({ url: `/api/google/callback?state=${replacedState}&code=code`, headers: { host: 'home.test' } })).statusCode, 400)
  permittedScope = true
  const staleState = await newState()
  await app.inject({ method: 'POST', url: '/api/admin/logout', headers: adminHeaders })
  assert.equal((await app.inject({ url: `/api/google/callback?state=${staleState}&code=code`, headers: { host: 'home.test' } })).statusCode, 400)
})
