import { resolve } from 'node:path'
import fastifyStatic from '@fastify/static'
import { createApp } from './app.ts'
import { safeDatabaseUrl } from './database.ts'
import { createRecoveryApp } from './recovery.ts'
import { prepareStartup } from './startup.ts'

const adminPassword = process.env.ADMIN_PASSWORD
if (!adminPassword) {
  console.error('Set ADMIN_PASSWORD to the master password for the admin page.')
  process.exit(1)
}

const databaseUrl = safeDatabaseUrl()
const { ready, initialError } = await prepareStartup(databaseUrl)
if (initialError) console.error(initialError)
const app = ready
  ? createApp(databaseUrl, adminPassword)
  : createRecoveryApp(databaseUrl, adminPassword, initialError)

if (process.env.NODE_ENV === 'production') {
  await app.register(fastifyStatic, { root: resolve(process.cwd(), '../client/dist') })
}

try {
  await app.listen({ port: Number(process.env.PORT ?? 3000), host: process.env.HOST ?? '127.0.0.1' })
} catch (error) {
  app.log.error(error)
  process.exitCode = 1
}
