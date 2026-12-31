import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { isoCBOR } from '@simplewebauthn/server/helpers'
import type { InjectOptions } from 'fastify'
import { createApp } from '../src/app.ts'

export const adminPassword = 'correct horse'
const headers = { host: 'home.test', origin: 'https://home.test' }

type App = ReturnType<typeof createApp>

function sha256(value: string | Buffer) {
  return createHash('sha256').update(value).digest()
}

export function cookieFrom(response: { headers: Record<string, unknown> }) {
  return String(response.headers['set-cookie']).split(';')[0]
}

// A software authenticator, so tests exercise the real WebAuthn verification.
export function createPasskey(app: App) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const { x: pointX, y: pointY } = publicKey.export({ format: 'jwk' })
  const credentialId = randomBytes(16)
  const id = credentialId.toString('base64url')
  const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, headers, payload })

  function clientData(type: string, challenge: string) {
    return Buffer.from(JSON.stringify({ type, challenge, origin: headers.origin, crossOrigin: false }))
  }

  return {
    async register(name: string) {
      const { challenge } = (await post('/api/auth/register/options', { name })).json<{ challenge: string }>()
      const key = isoCBOR.encode(new Map<number, number | Uint8Array>([
        [1, 2], [3, -7], [-1, 1],
        [-2, new Uint8Array(Buffer.from(pointX!, 'base64url'))], [-3, new Uint8Array(Buffer.from(pointY!, 'base64url'))],
      ]))
      // Flags: user present, user verified, credential data included.
      const authData = Buffer.concat([sha256('home.test'), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), Buffer.from([0, 16]), credentialId, key])
      const attestationObject = isoCBOR.encode(new Map<string, string | Uint8Array | Map<string, string>>([
        ['fmt', 'none'], ['attStmt', new Map()], ['authData', new Uint8Array(authData)],
      ]))
      return post('/api/auth/register', {
        id, rawId: id, type: 'public-key', clientExtensionResults: {},
        response: {
          clientDataJSON: clientData('webauthn.create', challenge).toString('base64url'),
          attestationObject: Buffer.from(attestationObject).toString('base64url'),
        },
      })
    },
    async assertion(flags = 0x05) {
      const { challenge } = (await post('/api/auth/login/options')).json<{ challenge: string }>()
      const clientDataJSON = clientData('webauthn.get', challenge)
      const authenticatorData = Buffer.concat([sha256('home.test'), Buffer.from([flags]), Buffer.alloc(4)])
      return {
        id, rawId: id, type: 'public-key', clientExtensionResults: {},
        response: {
          clientDataJSON: clientDataJSON.toString('base64url'),
          authenticatorData: authenticatorData.toString('base64url'),
          signature: sign('sha256', Buffer.concat([authenticatorData, sha256(clientDataJSON)]), privateKey).toString('base64url'),
        },
      }
    },
    async signIn() {
      return post('/api/auth/login', await this.assertion())
    },
  }
}

export async function signInAdmin(app: App) {
  return cookieFrom(await app.inject({ method: 'POST', url: '/api/admin/login', headers, payload: { password: adminPassword } }))
}

// The app as seen by an approved user named Alex.
export async function createSignedInApp(databaseUrl: string) {
  const app = createApp(databaseUrl, adminPassword)
  const passkey = createPasskey(app)
  await passkey.register('Alex')
  const cookie = await signInAdmin(app)
  const [user] = (await app.inject({ url: '/api/admin/users', headers: { cookie } })).json<Array<{ id: string }>>()
  await app.inject({ method: 'PATCH', url: `/api/admin/users/${user.id}`, headers: { cookie }, payload: { status: 'approved' } })
  const userCookie = cookieFrom(await passkey.signIn())
  return {
    inject: (options: InjectOptions) => app.inject({ ...options, headers: { cookie: userCookie } }),
    close: () => app.close(),
  }
}
