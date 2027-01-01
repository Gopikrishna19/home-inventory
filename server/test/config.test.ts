import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { test } from 'node:test'

test('local server reads its password from the environment file and has no default', async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-config-test-'))
  const configPath = join(directory, '.env')
  const environment = { ...process.env, DATABASE_URL: `file:${join(directory, 'test.db')}`, PORT: '0' }
  delete environment.ADMIN_PASSWORD
  writeFileSync(configPath, "ADMIN_PASSWORD=''\n", { mode: 0o600 })
  const empty = spawnSync(process.execPath, [`--env-file=${configPath}`, '--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(), env: environment, encoding: 'utf8',
  })
  assert.equal(empty.status, 1)
  assert.match(empty.stderr, /Set ADMIN_PASSWORD/)

  writeFileSync(configPath, "ADMIN_PASSWORD='local-test-password'\n", { mode: 0o600 })
  const server = spawn(process.execPath, [`--env-file=${configPath}`, '--import', 'tsx', 'src/index.ts'], {
    cwd: process.cwd(), env: environment, stdio: ['ignore', 'pipe', 'pipe'],
  })
  context.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit')
      server.kill('SIGTERM')
      await exited
    }
    rmSync(directory, { recursive: true, force: true })
  })
  const address = await new Promise<string>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Local server did not start.')), 5000)
    server.once('error', reject)
    server.once('exit', (code) => reject(new Error(`Local server exited before starting (${code}).`)))
    createInterface({ input: server.stdout }).on('line', (line) => {
      const match = line.match(/Server listening at (http:\/\/127\.0\.0\.1:\d+)/)
      if (match) {
        clearTimeout(timeout)
        resolve(match[1])
      }
    })
  })
  const login = (password: string) => fetch(`${address}/api/admin/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }),
  })
  assert.equal((await login('admin')).status, 401)
  const signedIn = await login('local-test-password')
  assert.equal(signedIn.status, 204)
  const cookie = signedIn.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie)
  const session = await fetch(`${address}/api/session`)
  assert.equal((await session.json() as { recovery: boolean }).recovery, true)
  const setup = await fetch(`${address}/api/admin/recovery/new`, {
    method: 'POST', headers: { cookie, origin: address },
  })
  assert.equal(setup.status, 200)
  assert.ok(existsSync(join(directory, 'test.db')))
})
