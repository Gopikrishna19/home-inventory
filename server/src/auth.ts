import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Transform, type Readable } from 'node:stream'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { registerGoogle } from './google.ts'
import type { createBackup } from './backup.ts'
import { createSessions, registerAdminLogin } from './sessions.ts'
import type { DriveFile } from './drive.ts'
import { validateUpload } from './restore.ts'

type SignedInUser = { id: string; name: string }
type Challenge = { name?: string; expiresAt: number }

const minute = 60_000
const publicRoutes = new Set([
  '/api/session', '/api/auth/register/options', '/api/auth/register', '/api/auth/login/options', '/api/auth/login',
  '/api/auth/logout', '/api/admin/login', '/api/admin/logout', '/api/google/callback',
])

const nameSchema = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' }
const bodySchema = (properties: Record<string, object>) => ({
  body: { type: 'object', additionalProperties: false, required: Object.keys(properties), properties },
})
const credentialSchema = {
  body: {
    type: 'object',
    required: ['id', 'response'],
    properties: {
      id: { type: 'string' },
      response: { type: 'object', required: ['clientDataJSON'], properties: { clientDataJSON: { type: 'string' } } },
    },
  },
}

function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode })
}

function removeExpired(entries: Map<string, { expiresAt: number }>) {
  for (const [key, entry] of entries) if (entry.expiresAt <= Date.now()) entries.delete(key)
}

// Passkeys are bound to the address in the browser, which must be the one this server was reached at.
function siteOf(request: FastifyRequest) {
  const origin = request.headers.origin
  if (!origin || !URL.canParse(origin) || new URL(origin).host !== request.host) {
    throw httpError(400, 'Open the app at its own address and try again.')
  }
  return { origin, domain: new URL(origin).hostname }
}

export function registerAuth(
  app: FastifyInstance, prisma: PrismaClient, adminPassword: string, databaseUrl: string,
  googleFetch: typeof fetch, backup: ReturnType<typeof createBackup>,
  restore: { drive: (expected: DriveFile) => Promise<void>; upload: (contents: Buffer) => Promise<void> },
) {
  // Kept in memory, so a restart signs everyone out and sessions never reach a database backup.
  const sessions = createSessions()
  const challenges = new Map<string, Challenge>()
  const users = new WeakMap<FastifyRequest, SignedInUser>()
  const { token: sessionToken, find: findSession, start: startSession, end: endSession } = sessions

  // Read from the database every time, so revoking access takes effect immediately.
  async function findUser(request: FastifyRequest) {
    const userId = findSession(request, 'user')?.userId
    if (!userId) return null
    return prisma.user.findFirst({ where: { id: userId, status: 'approved' }, select: { id: true, name: true } })
  }

  function takeChallenge(clientDataJSON: string) {
    let value: unknown
    try {
      value = JSON.parse(Buffer.from(clientDataJSON, 'base64url').toString()).challenge
    } catch {
      throw httpError(400, 'That passkey response could not be read.')
    }
    const challenge = typeof value === 'string' ? challenges.get(value) : undefined
    if (typeof value !== 'string' || !challenge || challenge.expiresAt <= Date.now()) {
      throw httpError(400, 'That took too long. Try again.')
    }
    challenges.delete(value)
    return { value, name: challenge.name }
  }

  function saveChallenge(value: string, name?: string) {
    removeExpired(challenges)
    challenges.set(value, { name, expiresAt: Date.now() + 5 * minute })
  }

  async function homeName() {
    return (await prisma.settings.findUnique({ where: { id: 1 } }))?.homeName ?? 'Home Inventory'
  }

  // Every API route needs an approved user unless it is listed as public or belongs to the admin.
  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url
    if (!route?.startsWith('/api/') || publicRoutes.has(route)) return
    if (route.startsWith('/api/admin/')) {
      if (!findSession(request, 'admin')) throw httpError(401, 'Enter the master password.')
      return
    }
    const user = await findUser(request)
    if (!user) throw httpError(401, 'Sign in to continue.')
    users.set(request, user)
  })

  registerGoogle(app, databaseUrl, {
    fetch: googleFetch,
    adminToken: (request) => sessionToken(request, 'admin'),
    isAdminActive: sessions.isAdminActive,
  })

  app.addContentTypeParser('application/vnd.sqlite3', { parseAs: 'buffer', bodyLimit: 1024 * 1024 * 1024 }, (_request, body, done) => {
    done(null, body)
  })

  async function limitUpload(request: FastifyRequest, _reply: unknown, payload: Readable) {
    const { uploadLimitMiB } = await prisma.backupState.findUniqueOrThrow({ where: { id: 1 } })
    if (!Number.isInteger(uploadLimitMiB) || uploadLimitMiB < 1 || uploadLimitMiB > 1024) {
      throw httpError(500, 'The upload limit is invalid. Check the backup settings.')
    }
    const limit = uploadLimitMiB * 1024 * 1024
    const tooLarge = () => httpError(413, `Database exceeds the ${uploadLimitMiB} MiB upload limit.`)
    if (Number(request.headers['content-length']) > limit) throw tooLarge()
    let received = 0
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length
        if (received > limit) callback(tooLarge())
        else callback(null, chunk)
      },
    })
    payload.on('error', (error) => limiter.destroy(error))
    limiter.on('error', () => {
      payload.unpipe(limiter)
      payload.resume()
    })
    return payload.pipe(limiter)
  }

  app.get('/api/admin/backup', async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    return backup.status()
  })
  app.get('/api/admin/backup/download', async (_request, reply) => {
    const directory = await mkdtemp(join(tmpdir(), 'home-inventory-download-'))
    const snapshot = join(directory, 'home-inventory.db')
    try {
      await prisma.$executeRaw`VACUUM INTO ${snapshot}`
      const content = await readFile(snapshot)
      return reply
        .header('cache-control', 'no-store')
        .header('content-type', 'application/vnd.sqlite3')
        .header('content-disposition', 'attachment; filename="home-inventory.db"')
        .header('x-content-type-options', 'nosniff')
        .send(content)
    } finally {
      await unlink(snapshot).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
      await rmdir(directory)
    }
  })
  app.post('/api/admin/backup/check', async () => {
    await backup.recheck()
    return backup.status()
  })
  app.put<{ Body: { enabled: boolean } }>('/api/admin/backup', {
    schema: bodySchema({ enabled: { type: 'boolean' } }),
  }, async (request) => {
    await prisma.backupState.update({ where: { id: 1 }, data: { enabled: request.body.enabled } })
    backup.schedule()
    return backup.status()
  })
  app.put<{ Body: { uploadLimitMiB: number } }>('/api/admin/backup/upload-limit', {
    schema: bodySchema({ uploadLimitMiB: { type: 'integer', minimum: 1, maximum: 1024 } }),
  }, async (request) => {
    siteOf(request)
    await prisma.backupState.update({
      where: { id: 1 }, data: { uploadLimitMiB: request.body.uploadLimitMiB, revision: { increment: 1 } },
    })
    return backup.status()
  })
  app.post<{ Body?: { override?: { fileId: string | null; modifiedTime: string | null } } }>('/api/admin/backup/now', async (request) => {
    const body: unknown = request.body
    if (body === undefined) return backup.manualBackup()
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'override')) {
      throw httpError(400, 'Invalid backup request.')
    }
    if (!('override' in body)) return backup.manualBackup()
    const override: unknown = body.override
    if (!override || typeof override !== 'object' || Array.isArray(override)
      || !('fileId' in override) || !('modifiedTime' in override)
      || Object.keys(override).some((key) => key !== 'fileId' && key !== 'modifiedTime')
      || (override.fileId !== null && typeof override.fileId !== 'string')
      || (override.modifiedTime !== null && typeof override.modifiedTime !== 'string')) {
      throw httpError(400, 'Invalid backup confirmation.')
    }
    return backup.manualBackup({ fileId: override.fileId, modifiedTime: override.modifiedTime })
  })

  app.post<{ Body: DriveFile }>('/api/admin/backup/restore', {
    schema: bodySchema({ id: { type: 'string', minLength: 1 }, modifiedTime: { type: 'string', minLength: 1 } }),
  }, async (request, reply) => {
    siteOf(request)
    await restore.drive(request.body)
    return reply.code(204).send()
  })

  app.post<{ Body: Buffer }>('/api/admin/backup/upload/validate', { preParsing: limitUpload }, async (request, reply) => {
    siteOf(request)
    await validateUpload(databaseUrl, request.body)
    return reply.code(204).send()
  })

  app.post<{ Body: Buffer }>('/api/admin/backup/upload', { preParsing: limitUpload }, async (request, reply) => {
    siteOf(request)
    await restore.upload(request.body)
    return reply.code(204).send()
  })

  app.get('/api/session', async (request) => ({
    homeName: await homeName(),
    userName: (await findUser(request))?.name ?? null,
    admin: Boolean(findSession(request, 'admin')),
  }))

  app.post<{ Body: { name: string } }>('/api/auth/register/options', { schema: bodySchema({ name: nameSchema }) }, async (request) => {
    const name = request.body.name.trim()
    const options = await generateRegistrationOptions({
      rpName: await homeName(),
      rpID: siteOf(request).domain,
      userName: name,
      userID: new Uint8Array(Buffer.from(randomUUID())),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    })
    saveChallenge(options.challenge, name)
    return options
  })
  app.post<{ Body: RegistrationResponseJSON }>('/api/auth/register', { schema: credentialSchema }, async (request, reply) => {
    const { origin, domain } = siteOf(request)
    const challenge = takeChallenge(request.body.response.clientDataJSON)
    if (!challenge.name) throw httpError(400, 'Request access again.')
    const result = await verifyRegistrationResponse({
      response: request.body, expectedChallenge: challenge.value, expectedOrigin: origin, expectedRPID: domain,
      requireUserVerification: true,
    }).catch((error) => {
      request.log.warn(error)
      return null
    })
    if (!result?.verified) throw httpError(400, 'That passkey could not be verified. Try again.')
    const { credential } = result.registrationInfo
    await prisma.user.create({
      data: {
        name: challenge.name, credentialId: credential.id, publicKey: new Uint8Array(credential.publicKey), counter: credential.counter,
      },
    })
    return reply.code(201).send({ status: 'pending' })
  })

  app.post('/api/auth/login/options', async (request) => {
    const options = await generateAuthenticationOptions({ rpID: siteOf(request).domain, userVerification: 'required' })
    saveChallenge(options.challenge)
    return options
  })
  app.post<{ Body: AuthenticationResponseJSON }>('/api/auth/login', { schema: credentialSchema }, async (request, reply) => {
    const { origin, domain } = siteOf(request)
    const challenge = takeChallenge(request.body.response.clientDataJSON)
    const user = await prisma.user.findUnique({ where: { credentialId: request.body.id } })
    if (!user) throw httpError(404, 'This passkey is not known here. Request access first.')
    const result = await verifyAuthenticationResponse({
      response: request.body, expectedChallenge: challenge.value, expectedOrigin: origin, expectedRPID: domain,
      credential: { id: user.credentialId, publicKey: user.publicKey, counter: user.counter },
      requireUserVerification: true,
    }).catch((error) => {
      request.log.warn(error)
      return null
    })
    if (!result?.verified) throw httpError(400, 'That passkey could not be verified. Try again.')
    await prisma.user.update({
      where: { id: user.id },
      // Signing in after a rejection asks the admin again.
      data: { counter: result.authenticationInfo.newCounter, ...(user.status === 'rejected' && { status: 'pending' }) },
    })
    if (user.status === 'approved') startSession(request, reply, 'user', user.id)
    return { status: user.status }
  })
  app.post('/api/auth/logout', async (request, reply) => endSession(request, reply, 'user'))

  registerAdminLogin(app, sessions, adminPassword)

  app.get('/api/admin/users', async () => prisma.user.findMany({
    orderBy: { createdAt: 'desc' }, select: { id: true, name: true, status: true, createdAt: true },
  }))
  app.patch<{ Params: { id: string }; Body: { status: string } }>('/api/admin/users/:id', {
    schema: bodySchema({ status: { enum: ['approved', 'rejected'] } }),
  }, async (request, reply) => {
    await prisma.user.update({ where: { id: request.params.id }, data: { status: request.body.status } })
    return reply.code(204).send()
  })
  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (request, reply) => {
    await prisma.user.delete({ where: { id: request.params.id } })
    return reply.code(204).send()
  })
  app.put<{ Body: { homeName: string } }>('/api/admin/settings', { schema: bodySchema({ homeName: nameSchema }) }, async (request) => {
    const data = { homeName: request.body.homeName.trim() }
    await prisma.settings.upsert({ where: { id: 1 }, create: data, update: data })
    return data
  })

  return (request: FastifyRequest) => {
    const user = users.get(request)
    if (!user) throw httpError(401, 'Sign in to continue.')
    return user
  }
}
