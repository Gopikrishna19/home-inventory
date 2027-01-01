import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'

type Session = { kind: 'user' | 'admin'; userId?: string; expiresAt: number }
const minute = 60_000
const sessionMinutes = { user: 12 * 60, admin: 60 }

function failure(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode })
}

export function createSessions() {
  const entries = new Map<string, Session>()

  function token(request: FastifyRequest, kind: Session['kind']) {
    return request.headers.cookie?.split('; ').find((cookie) => cookie.startsWith(`${kind}=`))?.slice(kind.length + 1)
  }

  function find(request: FastifyRequest, kind: Session['kind']) {
    const session = entries.get(token(request, kind) ?? '')
    return session?.kind === kind && session.expiresAt > Date.now() ? session : undefined
  }

  function isAdminActive(value: string) {
    const session = entries.get(value)
    return session?.kind === 'admin' && session.expiresAt > Date.now()
  }

  function start(request: FastifyRequest, reply: FastifyReply, kind: Session['kind'], userId?: string) {
    for (const [key, entry] of entries) if (entry.expiresAt <= Date.now()) entries.delete(key)
    const value = randomBytes(32).toString('base64url')
    entries.set(value, { kind, userId, expiresAt: Date.now() + sessionMinutes[kind] * minute })
    const secure = request.headers.origin?.startsWith('https:') ? '; Secure' : ''
    reply.header('set-cookie', `${kind}=${value}; Path=/api; HttpOnly; SameSite=Strict${secure}`)
  }

  function end(request: FastifyRequest, reply: FastifyReply, kind: Session['kind']) {
    entries.delete(token(request, kind) ?? '')
    reply.header('set-cookie', `${kind}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0`)
    return reply.code(204).send()
  }

  return { token, find, isAdminActive, start, end }
}

export function registerAdminLogin(app: FastifyInstance, sessions: ReturnType<typeof createSessions>, adminPassword: string) {
  let passwordFailures = 0
  let passwordLockedUntil = 0
  const digest = (value: string) => createHash('sha256').update(value).digest()

  app.post<{ Body: { password: string } }>('/api/admin/login', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['password'],
        properties: { password: { type: 'string', maxLength: 1000 } },
      },
    },
  }, async (request, reply) => {
    if (passwordLockedUntil > Date.now()) throw failure(429, 'Too many wrong passwords. Wait a minute and try again.')
    if (!timingSafeEqual(digest(request.body.password), digest(adminPassword))) {
      passwordFailures += 1
      if (passwordFailures >= 5) {
        passwordFailures = 0
        passwordLockedUntil = Date.now() + minute
      }
      throw failure(401, 'Wrong password.')
    }
    passwordFailures = 0
    sessions.start(request, reply, 'admin')
    return reply.code(204).send()
  })
  app.post('/api/admin/logout', async (request, reply) => sessions.end(request, reply, 'admin'))
}
