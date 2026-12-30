import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createApp } from '../src/app.ts'

test('cabinet and item operations preserve inventory and validate input', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  })
  const app = createApp(databaseUrl)

  try {
    const invalidCabinet = await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: '   ' } })
    assert.equal(invalidCabinet.statusCode, 400)
    const cabinetResponse = await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: ' Kitchen ' } })
    assert.equal(cabinetResponse.statusCode, 201)
    const cabinet = cabinetResponse.json<{ id: string; name: string }>()
    assert.equal(cabinet.name, 'Kitchen')

    const invalidItem = await app.inject({
      method: 'POST', url: '/api/items', payload: { name: 'Tea', quantity: 0, cabinetId: cabinet.id },
    })
    assert.equal(invalidItem.statusCode, 400)
    const invalidLocation = await app.inject({
      method: 'POST', url: '/api/items', payload: { name: 'Tea', quantity: 1, cabinetId: 'missing' },
    })
    assert.equal(invalidLocation.statusCode, 409)

    const itemResponse = await app.inject({
      method: 'POST', url: '/api/items',
      payload: { name: 'Tea', notes: 'Top shelf', quantity: 2, cabinetId: cabinet.id },
    })
    assert.equal(itemResponse.statusCode, 201)
    const item = itemResponse.json<{ id: string }>()
    const searchResponse = await app.inject({ method: 'GET', url: '/api/items?q=shelf' })
    assert.equal(searchResponse.json<unknown[]>().length, 1)
    const updateResponse = await app.inject({
      method: 'PUT', url: `/api/items/${item.id}`,
      payload: { name: 'Green tea', notes: null, quantity: 3, cabinetId: cabinet.id },
    })
    assert.equal(updateResponse.statusCode, 200)
    assert.equal(updateResponse.json<{ quantity: number }>().quantity, 3)

    const blockedDelete = await app.inject({ method: 'DELETE', url: `/api/cabinets/${cabinet.id}` })
    assert.equal(blockedDelete.statusCode, 409)
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/items/${item.id}` })).statusCode, 204)
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/cabinets/${cabinet.id}` })).statusCode, 204)
    assert.equal((await app.inject({ method: 'GET', url: `/api/items/${item.id}` })).statusCode, 404)
  } finally {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
