import { randomBytes } from 'node:crypto'
import { chmod, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { FastifyInstance, FastifyRequest } from 'fastify'

const driveScope = 'https://www.googleapis.com/auth/drive.file'
const tokenUrl = 'https://oauth2.googleapis.com/token'
type Credentials = { clientId: string; clientSecret: string; refreshToken?: string; account?: string }
type Pending = { adminToken: string; origin: string; expiresAt: number; generation: number }
type TokenResponse = { access_token?: string; refresh_token?: string; scope?: string }

function failure(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode })
}

export function googleCredentialsPath(databaseUrl: string) {
  const databasePath = decodeURIComponent(databaseUrl.replace(/^file:/, '').split('?')[0])
  return join(dirname(resolve(databasePath)), 'google-credentials.json')
}

export async function readGoogleCredentials(databaseUrl: string): Promise<Credentials | null> {
  let contents: string
  try {
    contents = await readFile(googleCredentialsPath(databaseUrl), 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  let data: unknown
  try {
    data = JSON.parse(contents)
  } catch {
    throw new Error('Invalid Google credentials file.')
  }
  if (!data || typeof data !== 'object' || !('clientId' in data) || typeof data.clientId !== 'string'
    || !('clientSecret' in data) || typeof data.clientSecret !== 'string'
    || ('refreshToken' in data && typeof data.refreshToken !== 'string')
    || ('account' in data && typeof data.account !== 'string')) {
    throw new Error('Invalid Google credentials file.')
  }
  return data as Credentials
}

export function registerGoogle(
  app: FastifyInstance,
  databaseUrl: string,
  options: { fetch: typeof fetch; adminToken: (request: FastifyRequest) => string | undefined; isAdminActive: (token: string) => boolean },
) {
  const credentialsPath = googleCredentialsPath(databaseUrl)
  const pending = new Map<string, Pending>()
  let generation = 0
  let writeQueue: Promise<void> = Promise.resolve()

  async function serializeWrite(action: () => Promise<void>) {
    const operation = writeQueue.then(action)
    writeQueue = operation.catch(() => {})
    await operation
  }

  const readCredentials = () => readGoogleCredentials(databaseUrl)

  async function saveCredentials(credentials: Credentials) {
    const temporaryPath = `${credentialsPath}.${randomBytes(12).toString('hex')}.tmp`
    try {
      const file = await open(temporaryPath, 'wx', 0o600)
      try {
        await file.writeFile(JSON.stringify(credentials))
      } finally {
        await file.close()
      }
      await chmod(temporaryPath, 0o600)
      await rename(temporaryPath, credentialsPath)
    } finally {
      await unlink(temporaryPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    }
  }

  function requestOrigin(request: FastifyRequest) {
    const origin = request.headers.origin
    if (!origin || !URL.canParse(origin)) throw failure(400, 'Open the admin page at its own address.')
    const parsed = new URL(origin)
    if (parsed.origin !== origin || parsed.host !== request.host
      || (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && parsed.hostname === 'localhost'))) {
      throw failure(400, 'Connect using HTTPS or localhost.')
    }
    return origin
  }

  async function tokenRequest(parameters: URLSearchParams): Promise<TokenResponse> {
    const response = await options.fetch(tokenUrl, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: parameters, signal: AbortSignal.timeout(15_000),
    })
    if (!response.ok) throw new Error('Google token request failed.')
    return response.json() as Promise<TokenResponse>
  }

  app.get('/api/admin/google', async (_request, reply) => {
    reply.header('cache-control', 'no-store')
    const credentials = await readCredentials()
    return { configured: Boolean(credentials), connected: Boolean(credentials?.refreshToken), clientId: credentials?.clientId ?? '', account: credentials?.account ?? null }
  })

  app.put<{ Body: { clientId: string; clientSecret: string } }>('/api/admin/google', {
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['clientId', 'clientSecret'],
        properties: {
          clientId: { type: 'string', minLength: 1, maxLength: 1000, pattern: '\\S' },
          clientSecret: { type: 'string', minLength: 1, maxLength: 1000, pattern: '\\S' },
        },
      },
    },
  }, async (request, reply) => {
    requestOrigin(request)
    generation += 1
    pending.clear()
    await serializeWrite(() => saveCredentials({ clientId: request.body.clientId.trim(), clientSecret: request.body.clientSecret.trim() }))
    return reply.code(204).send()
  })

  app.delete('/api/admin/google', async (request, reply) => {
    requestOrigin(request)
    generation += 1
    pending.clear()
    await serializeWrite(async () => {
      await unlink(credentialsPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    })
    return reply.code(204).send()
  })

  app.post('/api/admin/google/connect', async (request) => {
    const origin = requestOrigin(request)
    const adminToken = options.adminToken(request)
    const credentials = await readCredentials()
    if (!adminToken || !credentials) throw failure(400, 'Save your Google client ID and secret first.')
    for (const [state, entry] of pending) if (entry.expiresAt <= Date.now()) pending.delete(state)
    const state = randomBytes(32).toString('base64url')
    pending.set(state, { origin, adminToken, expiresAt: Date.now() + 10 * 60_000, generation })
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth')
    url.search = new URLSearchParams({
      client_id: credentials.clientId, redirect_uri: `${origin}/api/google/callback`, response_type: 'code',
      scope: driveScope, access_type: 'offline', prompt: 'consent', state,
    }).toString()
    return { url: url.toString() }
  })

  app.get<{ Querystring: { state?: string; code?: string; error?: string } }>('/api/google/callback', async (request, reply) => {
    reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer')
    const state = typeof request.query.state === 'string' ? request.query.state : ''
    const entry = pending.get(state)
    pending.delete(state)
    if (!entry || entry.expiresAt <= Date.now() || entry.generation !== generation || !options.isAdminActive(entry.adminToken)
      || new URL(entry.origin).host !== request.host) {
      throw failure(400, 'This Google connection request has expired. Start again from Admin.')
    }
    const redirect = (result: string) => reply.redirect(`${entry.origin}/#/admin?google=${result}`)
    if (request.query.error || typeof request.query.code !== 'string' || !request.query.code) return redirect('failed')
    try {
      const credentials = await readCredentials()
      if (!credentials) throw new Error('Google credentials no longer exist.')
      const token = await tokenRequest(new URLSearchParams({
        code: request.query.code, client_id: credentials.clientId, client_secret: credentials.clientSecret,
        redirect_uri: `${entry.origin}/api/google/callback`, grant_type: 'authorization_code',
      }))
      if (!token.refresh_token || !token.scope?.split(' ').includes(driveScope)) throw new Error('Google did not grant offline Drive access.')
      const refreshed = await tokenRequest(new URLSearchParams({
        client_id: credentials.clientId, client_secret: credentials.clientSecret,
        refresh_token: token.refresh_token, grant_type: 'refresh_token',
      }))
      if (!refreshed.access_token || (refreshed.scope && !refreshed.scope.split(' ').includes(driveScope))) {
        throw new Error('Google did not confirm Drive access.')
      }
      const response = await options.fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { authorization: `Bearer ${refreshed.access_token}` }, signal: AbortSignal.timeout(15_000),
      })
      if (!response.ok) throw new Error('Google Drive account lookup failed.')
      const info: { user?: { emailAddress?: string; displayName?: string } } = await response.json()
      const account = info.user?.emailAddress || info.user?.displayName
      if (!account) throw new Error('Google Drive did not return an account.')
      await serializeWrite(async () => {
        if (entry.generation !== generation || !options.isAdminActive(entry.adminToken)) throw new Error('Google connection request is no longer active.')
        await saveCredentials({ ...credentials, refreshToken: token.refresh_token, account })
      })
      return redirect('connected')
    } catch {
      request.log.error('Google connection failed; check OAuth credentials, redirect URI, Drive API and permissions.')
      return redirect('failed')
    }
  })
}
