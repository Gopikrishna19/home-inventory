import { randomBytes } from 'node:crypto'
import Fastify from 'fastify'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient, Prisma } from '../generated/prisma/client.ts'
import { registerAuth } from './auth.ts'
import { BackupError, createBackup } from './backup.ts'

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
  const app = Fastify({
    logger: {
      serializers: {
        req(request) {
          const url = request.url?.startsWith('/api/google/callback') ? '/api/google/callback' : request.url
          return { method: request.method, url, host: request.host, remoteAddress: request.ip }
        },
      },
    },
    ajv: { customOptions: { removeAdditional: false } },
  })
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })
  const backup = createBackup(prisma, databaseUrl, googleFetch, app.log)

  app.addHook('onReady', async () => { backup.schedule() })
  app.addHook('onResponse', async (request) => {
    if (request.routeOptions.url?.startsWith('/api/')
      && ((request.method !== 'GET' && request.method !== 'HEAD') || request.routeOptions.url === '/api/google/callback')) backup.schedule()
  })
  app.addHook('onClose', async () => {
    await backup.stop()
    await prisma.$disconnect()
  })
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof BackupError) return reply.code(error.statusCode).send({ message: error.message })
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2025') return reply.code(404).send({ message: 'Record not found.' })
      if (error.code === 'P2003') return reply.code(409).send({ message: 'This record is still in use.' })
      if (error.code === 'P2002') return reply.code(409).send({ message: 'A door with that name already exists in this cabinet.' })
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ message: error.message })
    }
    request.log.error(error)
    return reply.code(500).send({ message: 'An unexpected server error occurred.' })
  })

  const currentUser = registerAuth(app, prisma, adminPassword, databaseUrl, googleFetch, backup)

  app.get('/api/cabinets', async () => prisma.cabinet.findMany({
    orderBy: { name: 'asc' }, include: { _count: { select: { items: true } } },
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
