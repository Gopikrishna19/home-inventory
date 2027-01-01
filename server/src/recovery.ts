import { createHttpServer } from './http.ts'
import { registerGoogle } from './google.ts'
import { DriveError } from './drive.ts'
import { createSessions, registerAdminLogin } from './sessions.ts'
import { createDatabase, recoveryMessage, restoreDatabase, RestoreError, restoreUpload } from './restore.ts'

export function createRecoveryApp(databaseUrl: string, adminPassword: string, initialError: string | null, googleFetch: typeof fetch = fetch) {
  const app = createHttpServer()
  const sessions = createSessions()
  let busy = false
  let completed = false

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof RestoreError || error instanceof DriveError) return reply.code(error.statusCode).send({ message: error.message })
    if (error instanceof Error && 'statusCode' in error && typeof error.statusCode === 'number' && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ message: error.message })
    }
    request.log.error({ message: error instanceof Error ? error.message : 'Unknown error' }, 'Recovery request failed')
    return reply.code(500).send({ message: recoveryMessage(error) })
  })

  app.addHook('onRequest', async (request) => {
    const route = request.routeOptions.url
    if (!route?.startsWith('/api/') || ['/api/session', '/api/admin/login', '/api/admin/logout', '/api/google/callback'].includes(route)) return
    if (!sessions.find(request, 'admin')) throw new RestoreError(401, 'Enter the master password.')
  })
  registerAdminLogin(app, sessions, adminPassword)
  registerGoogle(app, databaseUrl, {
    fetch: googleFetch,
    adminToken: (request) => sessions.token(request, 'admin'),
    isAdminActive: sessions.isAdminActive,
  })
  app.get('/api/session', async (request, reply) => {
    reply.header('cache-control', 'no-store')
    const admin = Boolean(sessions.find(request, 'admin'))
    return { homeName: 'Home Inventory', userName: null, admin, recovery: true, recoveryError: admin ? initialError : null, completed }
  })

  async function perform(action: () => Promise<void>) {
    if (completed) throw new RestoreError(409, 'Recovery is complete. Restart the app.')
    if (busy) throw new RestoreError(409, 'Another recovery operation is already in progress.')
    busy = true
    try {
      await action()
      completed = true
      return { restartRequired: true }
    } finally {
      busy = false
    }
  }

  function verifyOrigin(origin: string | undefined, host: string) {
    if (!origin || !URL.canParse(origin) || new URL(origin).origin !== origin || new URL(origin).host !== host) {
      throw new RestoreError(400, 'Open the app at its own address and try again.')
    }
  }

  app.post('/api/admin/recovery/restore', async (request) => {
    verifyOrigin(request.headers.origin, request.host)
    return perform(() => restoreDatabase(databaseUrl, googleFetch))
  })
  // There is no saved upload limit without a database, so allow the largest configurable one.
  app.addContentTypeParser('application/vnd.sqlite3', { parseAs: 'buffer', bodyLimit: 1024 * 1024 * 1024 }, (_request, body, done) => {
    done(null, body)
  })
  app.post('/api/admin/recovery/upload', async (request) => {
    verifyOrigin(request.headers.origin, request.host)
    const contents = request.body
    if (!Buffer.isBuffer(contents)) throw new RestoreError(415, 'Choose a database file to upload.')
    return perform(() => restoreUpload(databaseUrl, contents))
  })
  app.post('/api/admin/recovery/new', async (request) => {
    verifyOrigin(request.headers.origin, request.host)
    return perform(() => createDatabase(databaseUrl))
  })
  return app
}
