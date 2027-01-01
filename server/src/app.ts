import { randomBytes } from 'node:crypto'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient, Prisma } from '../generated/prisma/client.ts'
import { registerAuth } from './auth.ts'
import { BackupError, createBackup } from './backup.ts'
import { createHttpServer } from './http.ts'
import { databasePath } from './database.ts'
import { restoreExistingDrive, restoreExistingUpload, RestoreError, RestoreRollbackError } from './restore.ts'
import type { FastifyRequest } from 'fastify'
import { DriveError, type DriveFile } from './drive.ts'

type CabinetBody = { name: string; notes?: string | null }
type ItemBody = { name: string; notes?: string | null; quantity: number; cabinetId: string; doorId?: string | null }
type ItemQuery = { q?: string }
type IdParams = { id: string }
type DoorParams = { cabinetId: string; doorId: string }
type DoorBody = { label: string }
type MoveBody = { itemIds: string[]; sourceCabinetId: string; destinationCabinetId: string; destinationDoorId: string | null }
type LinkBody = { cabinetId: string; doorId: string | null }

const linkSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['cabinetId', 'doorId'],
  properties: {
    cabinetId: { type: 'string', minLength: 1 },
    doorId: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
  },
}

const nameSchema = { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }
const notesSchema = { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] }
const cabinetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: nameSchema, notes: notesSchema },
}
const doorSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['label'],
  properties: { label: nameSchema },
}
const moveSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['itemIds', 'sourceCabinetId', 'destinationCabinetId', 'destinationDoorId'],
  properties: {
    itemIds: { type: 'array', minItems: 1, maxItems: 1000, uniqueItems: true, items: { type: 'string', minLength: 1 } },
    sourceCabinetId: { type: 'string', minLength: 1 },
    destinationCabinetId: { type: 'string', minLength: 1 },
    destinationDoorId: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
  },
}
const itemSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'quantity', 'cabinetId'],
  properties: {
    name: nameSchema,
    notes: notesSchema,
    quantity: { type: 'integer', minimum: 0, maximum: 1000000 },
    cabinetId: { type: 'string', minLength: 1 },
    doorId: { anyOf: [{ type: 'string', minLength: 1 }, { type: 'null' }] },
  },
}

export function createApp(databaseUrl: string, adminPassword: string, googleFetch: typeof fetch = fetch) {
  const app = createHttpServer()
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: `file:${databasePath(databaseUrl)}` }) })
  const backup = createBackup(prisma, databaseUrl, googleFetch, app.log)
  let maintenance = false
  let activeRequests = 0
  let drained: (() => void) | undefined
  const trackedRequests = new WeakSet<FastifyRequest>()

  function finishRequest(request: FastifyRequest) {
    if (!trackedRequests.delete(request)) return
    activeRequests -= 1
    if (activeRequests === 0) drained?.()
  }

  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url
    if (!route?.startsWith('/api/')) return
    if (maintenance) throw Object.assign(new Error('The inventory is temporarily unavailable while restoring.'), { statusCode: 503 })
    if (route === '/api/admin/backup/restore' || route === '/api/admin/backup/upload') return
    trackedRequests.add(request)
    activeRequests += 1
  })
  app.addHook('onResponse', async (request) => finishRequest(request))

  async function restore(action: () => Promise<void>) {
    if (maintenance) throw Object.assign(new Error('A restore is already in progress.'), { statusCode: 409 })
    maintenance = true
    let recoverable = true
    try {
      if (activeRequests) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            drained = undefined
            reject(Object.assign(new Error('Active requests did not finish. Try restoring again.'), { statusCode: 503 }))
          }, 30_000)
          drained = () => {
            clearTimeout(timer)
            drained = undefined
            resolve()
          }
        })
      }
      await backup.stop()
      await action()
    } catch (error) {
      if (error instanceof RestoreRollbackError) recoverable = false
      throw error
    } finally {
      if (recoverable) {
        maintenance = false
        backup.start()
      }
    }
  }

  app.addHook('onReady', async () => { backup.start() })
  app.addHook('onResponse', async (request) => {
    if (request.routeOptions.url?.startsWith('/api/')
      && ((request.method !== 'GET' && request.method !== 'HEAD') || request.routeOptions.url === '/api/google/callback')) backup.schedule()
    if (request.routeOptions.url === '/api/google/callback'
      || (request.routeOptions.url === '/api/admin/google' && request.method !== 'GET')) void backup.recheck()
  })
  app.addHook('onClose', async () => {
    await backup.stop()
    await prisma.$disconnect()
  })
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof BackupError || error instanceof RestoreError || error instanceof DriveError) {
      return reply.code(error.statusCode).send({ message: error.message })
    }
    if (error instanceof RestoreRollbackError) return reply.code(500).send({ message: error.message })
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2025') return reply.code(404).send({ message: 'Record not found.' })
      if (error.code === 'P2003') return reply.code(409).send({ message: 'This record is still in use.' })
      if (error.code === 'P2002') return reply.code(409).send({ message: 'A door with that name already exists in this cabinet.' })
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number'
      && (error.statusCode < 500 || error.statusCode === 503)) {
      return reply.code(error.statusCode).send({ message: error.message })
    }
    request.log.error(error)
    return reply.code(500).send({ message: 'An unexpected server error occurred.' })
  })

  const currentUser = registerAuth(app, prisma, adminPassword, databaseUrl, googleFetch, backup, {
    drive: (expected: DriveFile) => restore(() => restoreExistingDrive(databaseUrl, prisma, googleFetch, expected)),
    upload: (contents: Buffer) => restore(() => restoreExistingUpload(databaseUrl, prisma, contents)),
  })

  app.get('/api/cabinets', async () => prisma.cabinet.findMany({
    orderBy: { name: 'asc' }, include: { _count: { select: { doors: true, items: true } } },
  }))
  app.get<{ Params: IdParams }>('/api/cabinets/:id', async (request, reply) => {
    const cabinet = await prisma.cabinet.findUnique({
      where: { id: request.params.id },
      include: {
        doors: { orderBy: { label: 'asc' } },
        items: { orderBy: { name: 'asc' }, include: { cabinet: true, door: true } },
      },
    })
    return cabinet ?? reply.code(404).send({ message: 'Cabinet not found.' })
  })
  app.post<{ Body: CabinetBody }>('/api/cabinets', { schema: { body: cabinetSchema } }, async (request, reply) => {
    const cabinet = await prisma.cabinet.create({
      data: { name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
    })
    return reply.code(201).send(cabinet)
  })
  app.put<{ Params: IdParams; Body: CabinetBody }>('/api/cabinets/:id', { schema: { body: cabinetSchema } }, async (request) => {
    return prisma.cabinet.update({
      where: { id: request.params.id },
      data: { name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
    })
  })
  app.delete<{ Params: IdParams }>('/api/cabinets/:id', async (request, reply) => {
    await prisma.cabinet.delete({ where: { id: request.params.id } })
    return reply.code(204).send()
  })
  app.patch<{ Params: IdParams; Body: DoorBody }>('/api/cabinets/:id/default-list', { schema: { body: doorSchema } }, async (request) => {
    return prisma.cabinet.update({
      where: { id: request.params.id },
      data: { defaultListName: request.body.label.trim() },
    })
  })
  app.post<{ Params: IdParams; Body: DoorBody }>('/api/cabinets/:id/doors', { schema: { body: doorSchema } }, async (request, reply) => {
    const door = await prisma.door.create({ data: { label: request.body.label.trim(), cabinetId: request.params.id } })
    return reply.code(201).send(door)
  })
  app.put<{ Params: DoorParams; Body: DoorBody }>('/api/cabinets/:cabinetId/doors/:doorId', { schema: { body: doorSchema } }, async (request) => {
    return prisma.door.update({
      where: { id: request.params.doorId, cabinetId: request.params.cabinetId },
      data: { label: request.body.label.trim() },
    })
  })
  app.delete<{ Params: DoorParams }>('/api/cabinets/:cabinetId/doors/:doorId', async (request, reply) => {
    await prisma.door.delete({ where: { id: request.params.doorId, cabinetId: request.params.cabinetId } })
    return reply.code(204).send()
  })

  app.post<{ Body: LinkBody }>('/api/links', { schema: { body: linkSchema } }, async (request) => {
    const { cabinetId, doorId } = request.body
    const target = doorId
      ? await prisma.door.findFirst({ where: { id: doorId, cabinetId } })
      : await prisma.cabinet.findUnique({ where: { id: cabinetId } })
    if (!target) throw Object.assign(new Error('That location no longer exists.'), { statusCode: 404 })
    return await prisma.link.findFirst({ where: { cabinetId, doorId } })
      ?? prisma.link.create({ data: { code: randomBytes(6).toString('base64url'), cabinetId, doorId } })
  })
  app.get<{ Params: { code: string } }>('/api/links/:code', async (request, reply) => {
    const link = await prisma.link.findUnique({ where: { code: request.params.code } })
    return link ?? reply.code(404).send({ message: 'That code is not in this inventory.' })
  })

  app.get<{ Querystring: ItemQuery }>('/api/items', async (request) => {
    const query = request.query.q?.trim()
    return prisma.item.findMany({
      where: query ? { OR: [{ name: { contains: query } }, { notes: { contains: query } }] } : undefined,
      orderBy: { name: 'asc' },
      include: { cabinet: true, door: true },
    })
  })
  app.get<{ Params: IdParams }>('/api/items/:id', async (request, reply) => {
    const item = await prisma.item.findUnique({ where: { id: request.params.id }, include: { cabinet: true, door: true } })
    return item ?? reply.code(404).send({ message: 'Item not found.' })
  })
  app.post<{ Body: ItemBody }>('/api/items', { schema: { body: itemSchema } }, async (request, reply) => {
    const item = await prisma.$transaction(async (transaction) => {
      if (request.body.doorId && !await transaction.door.findFirst({
        where: { id: request.body.doorId, cabinetId: request.body.cabinetId },
      })) {
        throw Object.assign(new Error('The door must belong to the selected cabinet.'), { statusCode: 400 })
      }
      return transaction.item.create({
        data: { ...request.body, name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
        include: { cabinet: true, door: true },
      })
    })
    return reply.code(201).send(item)
  })
  app.post<{ Body: { items: ItemBody[] } }>('/api/items/bulk', {
    schema: {
      body: {
        type: 'object',
        additionalProperties: false,
        required: ['items'],
        properties: { items: { type: 'array', minItems: 1, maxItems: 100, items: itemSchema } },
      },
    },
  }, async (request, reply) => {
    const items = await prisma.$transaction(async (transaction) => {
      const created = []
      for (const item of request.body.items) {
        if (item.doorId && !await transaction.door.findFirst({
          where: { id: item.doorId, cabinetId: item.cabinetId },
        })) {
          throw Object.assign(new Error('The door must belong to the selected cabinet.'), { statusCode: 400 })
        }
        created.push(await transaction.item.create({
          data: { ...item, name: item.name.trim(), notes: item.notes?.trim() || null },
          include: { cabinet: true, door: true },
        }))
      }
      return created
    })
    return reply.code(201).send(items)
  })
  app.post<{ Body: MoveBody }>('/api/items/move', { schema: { body: moveSchema } }, async (request) => {
    const { itemIds, sourceCabinetId, destinationCabinetId, destinationDoorId } = request.body
    return prisma.$transaction(async (transaction) => {
      const destination = await transaction.cabinet.findUnique({ where: { id: destinationCabinetId } })
      if (!destination) {
        throw Object.assign(new Error('The destination cabinet no longer exists.'), { statusCode: 404 })
      }
      if (destinationDoorId && !await transaction.door.findFirst({
        where: { id: destinationDoorId, cabinetId: destinationCabinetId },
      })) {
        throw Object.assign(new Error('The door must belong to the destination cabinet.'), { statusCode: 400 })
      }
      const items = await transaction.item.findMany({ where: { id: { in: itemIds }, cabinetId: sourceCabinetId } })
      if (items.length !== itemIds.length) {
        throw Object.assign(new Error('Some selected items are no longer in this cabinet. Refresh and try again.'), { statusCode: 409 })
      }
      await transaction.item.updateMany({
        where: { id: { in: itemIds }, cabinetId: sourceCabinetId },
        data: { cabinetId: destinationCabinetId, doorId: destinationDoorId },
      })
      if (sourceCabinetId !== destinationCabinetId) {
        await transaction.inventoryLog.createMany({
          data: items.map((item) => ({
            itemId: item.id,
            itemName: item.name,
            userName: currentUser(request).name,
            fromCabinetId: sourceCabinetId,
            toCabinetId: destinationCabinetId,
            action: 'move',
          })),
        })
      }
      return {
        items: await transaction.item.findMany({
          where: { id: { in: itemIds } },
          include: { cabinet: true, door: true },
        }),
      }
    })
  })
  app.patch<{ Params: IdParams; Body: { name: string } }>('/api/items/:id/name', {
    schema: {
      body: { type: 'object', additionalProperties: false, required: ['name'], properties: { name: nameSchema } },
    },
  }, async (request) => prisma.item.update({
    where: { id: request.params.id },
    data: { name: request.body.name.trim() },
    include: { cabinet: true, door: true },
  }))
  app.put<{ Params: IdParams; Body: ItemBody }>('/api/items/:id', { schema: { body: itemSchema } }, async (request) => {
    return prisma.$transaction(async (transaction) => {
      const existing = await transaction.item.findUniqueOrThrow({ where: { id: request.params.id } })
      const doorId = request.body.doorId === undefined
        ? (existing.cabinetId === request.body.cabinetId ? existing.doorId : null)
        : request.body.doorId
      if (doorId && !await transaction.door.findFirst({ where: { id: doorId, cabinetId: request.body.cabinetId } })) {
        throw Object.assign(new Error('The door must belong to the selected cabinet.'), { statusCode: 400 })
      }
      const updated = await transaction.item.update({
        where: { id: request.params.id },
        data: { ...request.body, doorId, name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
        include: { cabinet: true, door: true },
      })
      if (existing.cabinetId !== updated.cabinetId) {
        await transaction.inventoryLog.create({
          data: {
            itemId: existing.id,
            itemName: updated.name,
            userName: currentUser(request).name,
            fromCabinetId: existing.cabinetId,
            toCabinetId: updated.cabinetId,
            action: 'move',
          },
        })
      }
      return updated
    })
  })
  app.delete<{ Params: IdParams }>('/api/items/:id', async (request, reply) => {
    await prisma.item.delete({ where: { id: request.params.id } })
    return reply.code(204).send()
  })
  return app
}
