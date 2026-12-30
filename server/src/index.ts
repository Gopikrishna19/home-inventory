import { resolve } from 'node:path'
import fastifyStatic from '@fastify/static'
import { createApp } from './app.ts'

const app = createApp(process.env.DATABASE_URL ?? 'file:./prisma/inventory.db')

if (process.env.NODE_ENV === 'production') {
  await app.register(fastifyStatic, { root: resolve(process.cwd(), '../client/dist') })
}

try {
  await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' })
} catch (error) {
  app.log.error(error)
  process.exitCode = 1
}
