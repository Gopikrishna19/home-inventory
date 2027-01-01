import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient } from '../generated/prisma/client.ts'
import { createSignedInApp } from './passkey.ts'

test('cabinet and item operations preserve inventory and validate input', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: databaseUrl },
    stdio: 'pipe',
  })

  test('bulk moves preserve items, validate locations, and record cross-cabinet moves atomically', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'home-inventory-move-test-'))
    const databaseUrl = `file:${join(directory, 'test.db')}`
    writeFileSync(join(directory, 'test.db'), '')
    execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
    })
    const app = await createSignedInApp(databaseUrl)
    const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })

    try {
      const source = (await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: 'Source' } })).json<{ id: string }>()
      const target = (await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: 'Target' } })).json<{ id: string }>()
      const sourceDoor = (await app.inject({
        method: 'POST', url: `/api/cabinets/${source.id}/doors`, payload: { label: 'Source door' },
      })).json<{ id: string }>()
      const targetDoor = (await app.inject({
        method: 'POST', url: `/api/cabinets/${target.id}/doors`, payload: { label: 'Target door' },
      })).json<{ id: string }>()
      const first = (await app.inject({
        method: 'POST', url: '/api/items', payload: { name: 'First', notes: 'Keep this', quantity: 0, cabinetId: source.id },
      })).json<{ id: string }>()
      const second = (await app.inject({
        method: 'POST', url: '/api/items', payload: { name: 'Second', quantity: 3, cabinetId: source.id, doorId: sourceDoor.id },
      })).json<{ id: string }>()
      const payload = {
        itemIds: [first.id, second.id], sourceCabinetId: source.id,
        destinationCabinetId: target.id, destinationDoorId: targetDoor.id,
      }

      assert.equal((await app.inject({
        method: 'POST', url: '/api/items/move', payload: { ...payload, destinationDoorId: sourceDoor.id },
      })).statusCode, 400)
      assert.equal((await app.inject({
        method: 'POST', url: '/api/items/move', payload: { ...payload, destinationCabinetId: 'missing' },
      })).statusCode, 404)
      assert.equal((await app.inject({
        method: 'POST', url: '/api/items/move', payload: { ...payload, itemIds: [first.id, 'missing'] },
      })).statusCode, 409)
      assert.equal((await app.inject({
        method: 'POST', url: '/api/items/move', payload: { ...payload, itemIds: [first.id, first.id] },
      })).statusCode, 400)
      assert.equal((await prisma.item.findUniqueOrThrow({ where: { id: first.id } })).cabinetId, source.id)
      assert.equal(await prisma.inventoryLog.count(), 0)

      const sameCabinet = await app.inject({
        method: 'POST', url: '/api/items/move',
        payload: { ...payload, destinationCabinetId: source.id, destinationDoorId: sourceDoor.id },
      })
      assert.equal(sameCabinet.statusCode, 200)
      assert.equal(sameCabinet.json<{ items: Array<{ doorId: string }> }>().items.every((item) => item.doorId === sourceDoor.id), true)
      assert.equal(await prisma.inventoryLog.count(), 0)

      await prisma.$executeRawUnsafe(`CREATE TRIGGER reject_move_log BEFORE INSERT ON "InventoryLog" BEGIN SELECT RAISE(ABORT, 'log failed'); END`)
      assert.ok((await app.inject({ method: 'POST', url: '/api/items/move', payload })).statusCode >= 400)
      assert.equal((await prisma.item.findUniqueOrThrow({ where: { id: first.id } })).cabinetId, source.id)
      assert.equal((await prisma.item.findUniqueOrThrow({ where: { id: second.id } })).cabinetId, source.id)
      assert.equal(await prisma.inventoryLog.count(), 0)
      await prisma.$executeRawUnsafe('DROP TRIGGER reject_move_log')

      const moved = await app.inject({ method: 'POST', url: '/api/items/move', payload })
      assert.equal(moved.statusCode, 200)
      const items = moved.json<{ items: Array<{ id: string; cabinetId: string; doorId: string; notes: string | null; quantity: number }> }>().items
      assert.equal(items.length, 2)
      assert.equal(items.every((item) => item.cabinetId === target.id && item.doorId === targetDoor.id), true)
      assert.equal(items.find((item) => item.id === first.id)?.notes, 'Keep this')
      assert.equal(items.find((item) => item.id === first.id)?.quantity, 0)
      assert.equal(items.find((item) => item.id === second.id)?.quantity, 3)
      const logs = await prisma.inventoryLog.findMany()
      assert.equal(logs.length, 2)
      assert.equal(logs.every((log) => log.fromCabinetId === source.id && log.toCabinetId === target.id && log.action === 'move' && log.userName === 'Alex'), true)
      assert.equal((await app.inject({ method: 'POST', url: '/api/items/move', payload })).statusCode, 409)

      const rename = await app.inject({ method: 'PATCH', url: `/api/items/${first.id}/name`, payload: { name: 'Renamed' } })
      assert.equal(rename.statusCode, 200)
      assert.equal(rename.json<{ cabinetId: string; doorId: string }>().cabinetId, target.id)
      assert.equal(rename.json<{ doorId: string }>().doorId, targetDoor.id)
      const singleMove = await app.inject({
        method: 'PUT', url: `/api/items/${first.id}`,
        payload: { name: 'Renamed', notes: 'Keep this', quantity: 0, cabinetId: source.id },
      })
      assert.equal(singleMove.statusCode, 200)
      assert.equal(await prisma.inventoryLog.count(), 3)
      assert.equal((await app.inject({ method: 'DELETE', url: `/api/items/${first.id}` })).statusCode, 204)
      const retainedLog = await prisma.inventoryLog.findFirstOrThrow({ where: { itemName: 'First' } })
      assert.equal(retainedLog.itemId, null)
    } finally {
      await app.close()
      await prisma.$disconnect()
      rmSync(directory, { recursive: true, force: true })
    }
  })
  const app = await createSignedInApp(databaseUrl)

  try {
    const invalidCabinet = await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: '   ' } })
    assert.equal(invalidCabinet.statusCode, 400)
    const cabinetResponse = await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: ' Kitchen ' } })
    assert.equal(cabinetResponse.statusCode, 201)
    const cabinet = cabinetResponse.json<{ id: string; name: string }>()
    assert.equal(cabinet.name, 'Kitchen')

    const invalidItem = await app.inject({
      method: 'POST', url: '/api/items', payload: { name: 'Tea', quantity: -1, cabinetId: cabinet.id },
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
    const emptyItemResponse = await app.inject({
      method: 'POST', url: '/api/items',
      payload: { name: 'Empty bottle', quantity: 0, cabinetId: cabinet.id },
    })
    assert.equal(emptyItemResponse.statusCode, 201)
    const emptyItem = emptyItemResponse.json<{ id: string; quantity: number }>()
    assert.equal(emptyItem.quantity, 0)
    const emptySearch = await app.inject({ method: 'GET', url: '/api/items?q=Empty' })
    assert.equal(emptySearch.json<Array<{ quantity: number }>>()[0].quantity, 0)
    const restocked = await app.inject({
      method: 'PUT', url: `/api/items/${emptyItem.id}`,
      payload: { name: 'Empty bottle', quantity: 1, cabinetId: cabinet.id },
    })
    assert.equal(restocked.statusCode, 200)
    assert.equal(restocked.json<{ quantity: number }>().quantity, 1)
    const depleted = await app.inject({
      method: 'PUT', url: `/api/items/${emptyItem.id}`,
      payload: { name: 'Empty bottle', quantity: 0, cabinetId: cabinet.id },
    })
    assert.equal(depleted.statusCode, 200)
    assert.equal(depleted.json<{ quantity: number }>().quantity, 0)
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/items/${emptyItem.id}` })).statusCode, 204)
    const defaultList = await app.inject({
      method: 'PATCH', url: `/api/cabinets/${cabinet.id}/default-list`, payload: { label: 'Worktop' },
    })
    assert.equal(defaultList.statusCode, 200)
    assert.equal(defaultList.json<{ defaultListName: string }>().defaultListName, 'Worktop')

    const doorResponse = await app.inject({
      method: 'POST', url: `/api/cabinets/${cabinet.id}/doors`, payload: { label: 'Left door' },
    })
    assert.equal(doorResponse.statusCode, 201)
    const door = doorResponse.json<{ id: string }>()
    assert.equal((await app.inject({
      method: 'POST', url: `/api/cabinets/${cabinet.id}/doors`, payload: { label: 'Left door' },
    })).statusCode, 409)
    const listed = (await app.inject({ method: 'GET', url: '/api/cabinets' }))
      .json<{ id: string; _count: { doors: number } }[]>()
    assert.equal(listed.find((entry) => entry.id === cabinet.id)?._count.doors, 1)

    const otherCabinetResponse = await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name: 'Garage' } })
    const otherCabinet = otherCabinetResponse.json<{ id: string }>()
    const invalidDoor = await app.inject({
      method: 'POST', url: '/api/items',
      payload: { name: 'Invalid', quantity: 1, cabinetId: otherCabinet.id, doorId: door.id },
    })
    assert.equal(invalidDoor.statusCode, 400)
    const invalidBatch = await app.inject({
      method: 'POST', url: '/api/items/bulk',
      payload: { items: [
        { name: 'Batch one', quantity: 1, cabinetId: cabinet.id, doorId: door.id },
        { name: 'Batch two', quantity: 1, cabinetId: otherCabinet.id, doorId: door.id },
      ] },
    })
    assert.equal(invalidBatch.statusCode, 400)
    assert.equal((await app.inject({ method: 'GET', url: '/api/items?q=Batch' })).json<unknown[]>().length, 0)
    const batch = await app.inject({
      method: 'POST', url: '/api/items/bulk',
      payload: { items: [
        { name: 'Batteries', quantity: 1, cabinetId: cabinet.id, doorId: door.id },
        { name: 'Torch', quantity: 1, cabinetId: cabinet.id, doorId: door.id },
      ] },
    })
    assert.equal(batch.statusCode, 201)
    const added = batch.json<Array<{ id: string; doorId: string }>>()
    assert.equal(added.length, 2)
    assert.equal(added[0].doorId, door.id)
    const searchDoor = await app.inject({ method: 'GET', url: '/api/items?q=Batteries' })
    assert.equal(searchDoor.json<Array<{ door: { label: string } }>>()[0].door.label, 'Left door')
    const itemAtDoor = await app.inject({
      method: 'PUT', url: `/api/items/${item.id}`,
      payload: { name: 'Tea', notes: 'Top shelf', quantity: 2, cabinetId: cabinet.id, doorId: door.id },
    })
    assert.equal(itemAtDoor.json<{ doorId: string }>().doorId, door.id)
    const renameAtDoor = await app.inject({
      method: 'PUT', url: `/api/items/${item.id}`,
      payload: { name: 'Tea', notes: 'Top shelf', quantity: 2, cabinetId: cabinet.id },
    })
    assert.equal(renameAtDoor.json<{ doorId: string }>().doorId, door.id)
    const moveCabinet = await app.inject({
      method: 'PUT', url: `/api/items/${item.id}`,
      payload: { name: 'Tea', notes: 'Top shelf', quantity: 2, cabinetId: otherCabinet.id },
    })
    assert.equal(moveCabinet.json<{ doorId: string | null }>().doorId, null)
    const moveBack = await app.inject({
      method: 'PUT', url: `/api/items/${item.id}`,
      payload: { name: 'Tea', notes: 'Top shelf', quantity: 2, cabinetId: cabinet.id },
    })
    assert.equal(moveBack.statusCode, 200)
    assert.equal((await app.inject({
      method: 'DELETE', url: `/api/cabinets/${otherCabinet.id}/doors/${door.id}`,
    })).statusCode, 404)
    assert.equal((await app.inject({
      method: 'DELETE', url: `/api/cabinets/${cabinet.id}/doors/${door.id}`,
    })).statusCode, 204)
    const moved = await app.inject({ method: 'GET', url: `/api/items/${added[0].id}` })
    assert.equal(moved.json<{ doorId: string | null }>().doorId, null)
    for (const addedItem of added) {
      assert.equal((await app.inject({ method: 'DELETE', url: `/api/items/${addedItem.id}` })).statusCode, 204)
    }
    assert.equal((await app.inject({ method: 'DELETE', url: `/api/cabinets/${otherCabinet.id}` })).statusCode, 204)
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

test('links give each location one short code that outlives a deleted door', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'home-inventory-link-test-'))
  const databaseUrl = `file:${join(directory, 'test.db')}`
  writeFileSync(join(directory, 'test.db'), '')
  execFileSync('npm', ['exec', 'prisma', 'migrate', 'deploy'], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe',
  })
  const app = await createSignedInApp(databaseUrl)

  try {
    const createCabinet = async (name: string) => (await app.inject({ method: 'POST', url: '/api/cabinets', payload: { name } })).json<{ id: string }>()
    const cabinet = await createCabinet('Kitchen')
    const otherCabinet = await createCabinet('Garage')
    const door = (await app.inject({
      method: 'POST', url: `/api/cabinets/${cabinet.id}/doors`, payload: { label: 'Left' },
    })).json<{ id: string }>()
    const link = (cabinetId: string, doorId: string | null) => app.inject({ method: 'POST', url: '/api/links', payload: { cabinetId, doorId } })

    const doorCode = (await link(cabinet.id, door.id)).json<{ code: string }>().code
    const cabinetCode = (await link(cabinet.id, null)).json<{ code: string }>().code
    assert.match(doorCode, /^[\w-]{8}$/)
    assert.notEqual(cabinetCode, doorCode)
    assert.equal((await link(cabinet.id, door.id)).json<{ code: string }>().code, doorCode)
    assert.equal((await link(otherCabinet.id, door.id)).statusCode, 404)
    assert.equal((await link('missing', null)).statusCode, 404)
    assert.equal((await app.inject({ method: 'GET', url: '/api/links/missing' })).statusCode, 404)

    await app.inject({ method: 'DELETE', url: `/api/cabinets/${cabinet.id}/doors/${door.id}` })
    const resolved = await app.inject({ method: 'GET', url: `/api/links/${doorCode}` })
    assert.deepEqual(resolved.json(), { code: doorCode, cabinetId: cabinet.id, doorId: door.id })
  } finally {
    await app.close()
    rmSync(directory, { recursive: true, force: true })
  }
})
