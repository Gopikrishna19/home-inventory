import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import {
  generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse,
  type AuthenticationResponseJSON, type RegistrationResponseJSON,
} from '@simplewebauthn/server'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PrismaClient } from '../generated/prisma/client.ts'
import { registerGoogle } from './google.ts'
import type { createBackup } from './backup.ts'

type SignedInUser = { id: string; name: string }
type Session = { kind: 'user' | 'admin'; userId?: string; expiresAt: number }
type Challenge = { name?: string; expiresAt: number }

const minute = 60_000
const sessionMinutes = { user: 12 * 60, admin: 60 }
const maxPasswordFailures = 5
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

function digest(value: string) {
  return createHash('sha256').update(value).digest()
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
) {
  // Kept in memory, so a restart signs everyone out and sessions never reach a database backup.
  const sessions = new Map<string, Session>()
  const challenges = new Map<string, Challenge>()
  const users = new WeakMap<FastifyRequest, SignedInUser>()
  let passwordFailures = 0
  let passwordLockedUntil = 0

  function sessionToken(request: FastifyRequest, kind: Session['kind']) {
    return request.headers.cookie?.split('; ').find((cookie) => cookie.startsWith(`${kind}=`))?.slice(kind.length + 1)
  }

  function findSession(request: FastifyRequest, kind: Session['kind']) {
    const session = sessions.get(sessionToken(request, kind) ?? '')
    return session?.kind === kind && session.expiresAt > Date.now() ? session : undefined
  }

  function startSession(request: FastifyRequest, reply: FastifyReply, kind: Session['kind'], userId?: string) {
    removeExpired(sessions)
    const token = randomBytes(32).toString('base64url')
    sessions.set(token, { kind, userId, expiresAt: Date.now() + sessionMinutes[kind] * minute })
    const secure = request.headers.origin?.startsWith('https:') ? '; Secure' : ''
    reply.header('set-cookie', `${kind}=${token}; Path=/api; HttpOnly; SameSite=Strict${secure}`)
  }

  function endSession(request: FastifyRequest, reply: FastifyReply, kind: Session['kind']) {
    sessions.delete(sessionToken(request, kind) ?? '')
    reply.header('set-cookie', `${kind}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0`)
    return reply.code(204).send()
  }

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
    isAdminActive: (token) => {
      const session = sessions.get(token)
      return session?.kind === 'admin' && session.expiresAt > Date.now()
    },
  })

  app.get('/api/admin/backup', async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    return backup.status()
  })
  app.put<{ Body: { enabled: boolean } }>('/api/admin/backup', {
    schema: bodySchema({ enabled: { type: 'boolean' } }),
  }, async (request) => {
    await prisma.backupState.update({ where: { id: 1 }, data: { enabled: request.body.enabled } })
    backup.schedule()
    return backup.status()
  })
  app.post('/api/admin/backup/now', async () => backup.manualBackup())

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

  app.post<{ Body: { password: string } }>('/api/admin/login', {
    schema: bodySchema({ password: { type: 'string', maxLength: 1000 } }),
  }, async (request, reply) => {
    if (passwordLockedUntil > Date.now()) throw httpError(429, 'Too many wrong passwords. Wait a minute and try again.')
    if (!timingSafeEqual(digest(request.body.password), digest(adminPassword))) {
      passwordFailures += 1
      if (passwordFailures >= maxPasswordFailures) {
        passwordFailures = 0
        passwordLockedUntil = Date.now() + minute
      }
      throw httpError(401, 'Wrong password.')
    }
    passwordFailures = 0
    startSession(request, reply, 'admin')
    return reply.code(204).send()
  })
  app.post('/api/admin/logout', async (request, reply) => endSession(request, reply, 'admin'))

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
