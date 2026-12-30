import Fastify from 'fastify'
import { PrismaBetterSqlite3 } from '@prisma/adapter-better-sqlite3'
import { PrismaClient, Prisma } from '../generated/prisma/client.ts'

type CabinetBody = { name: string; notes?: string | null }
type ItemBody = { name: string; notes?: string | null; quantity: number; cabinetId: string }
type ItemQuery = { q?: string }
type IdParams = { id: string }

const nameSchema = { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' }
const notesSchema = { anyOf: [{ type: 'string', maxLength: 2000 }, { type: 'null' }] }
const cabinetSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name'],
  properties: { name: nameSchema, notes: notesSchema },
}
const itemSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['name', 'quantity', 'cabinetId'],
  properties: {
    name: nameSchema,
    notes: notesSchema,
    quantity: { type: 'integer', minimum: 1, maximum: 1000000 },
    cabinetId: { type: 'string', minLength: 1 },
  },
}

export function createApp(databaseUrl: string) {
  const app = Fastify({ logger: true, ajv: { customOptions: { removeAdditional: false } } })
  const prisma = new PrismaClient({ adapter: new PrismaBetterSqlite3({ url: databaseUrl }) })

  app.addHook('onClose', async () => { await prisma.$disconnect() })
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2025') return reply.code(404).send({ message: 'Record not found.' })
      if (error.code === 'P2003') return reply.code(409).send({ message: 'This record is still in use.' })
    }
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ message: error.message })
    }
    request.log.error(error)
    return reply.code(500).send({ message: 'An unexpected server error occurred.' })
  })

  app.get('/api/cabinets', async () => prisma.cabinet.findMany({
    orderBy: { name: 'asc' }, include: { _count: { select: { items: true } } },
  }))
  app.get<{ Params: IdParams }>('/api/cabinets/:id', async (request, reply) => {
    const cabinet = await prisma.cabinet.findUnique({ where: { id: request.params.id } })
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

  app.get<{ Querystring: ItemQuery }>('/api/items', async (request) => {
    const query = request.query.q?.trim()
    return prisma.item.findMany({
      where: query ? { OR: [{ name: { contains: query } }, { notes: { contains: query } }] } : undefined,
      orderBy: { name: 'asc' },
      include: { cabinet: true },
    })
  })
  app.get<{ Params: IdParams }>('/api/items/:id', async (request, reply) => {
    const item = await prisma.item.findUnique({ where: { id: request.params.id }, include: { cabinet: true } })
    return item ?? reply.code(404).send({ message: 'Item not found.' })
  })
  app.post<{ Body: ItemBody }>('/api/items', { schema: { body: itemSchema } }, async (request, reply) => {
    const item = await prisma.item.create({
      data: { ...request.body, name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
      include: { cabinet: true },
    })
    return reply.code(201).send(item)
  })
  app.put<{ Params: IdParams; Body: ItemBody }>('/api/items/:id', { schema: { body: itemSchema } }, async (request) => {
    return prisma.item.update({
      where: { id: request.params.id },
      data: { ...request.body, name: request.body.name.trim(), notes: request.body.notes?.trim() || null },
      include: { cabinet: true },
    })
  })
  app.delete<{ Params: IdParams }>('/api/items/:id', async (request, reply) => {
    await prisma.item.delete({ where: { id: request.params.id } })
    return reply.code(204).send()
  })
  return app
}
