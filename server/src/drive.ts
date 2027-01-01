import type { GoogleCredentials } from './google.ts'

const backupQuery = "appProperties has { key='app' and value='home-nfc-inventory' } and appProperties has { key='role' and value='sqlite-backup' } and trashed = false"

export class DriveError extends Error {
  constructor(public statusCode: number, message: string, public googleStatus?: number, public retryAfter?: string | null) {
    super(message)
  }
}

export type DriveFile = { id: string; modifiedTime: string }

export async function findDriveBackup(credentials: GoogleCredentials | null, googleFetch: typeof fetch) {
  if (!credentials?.refreshToken || !credentials.account) throw new DriveError(409, 'Connect Google Drive first.')
  const tokenResponse = await googleFetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: credentials.clientId, client_secret: credentials.clientSecret,
      refresh_token: credentials.refreshToken, grant_type: 'refresh_token',
    }),
    signal: AbortSignal.timeout(30_000),
  })
  if (!tokenResponse.ok) {
    const message = tokenResponse.status === 429 || tokenResponse.status >= 500
      ? `Google authorization is temporarily unavailable (${tokenResponse.status}).`
      : 'Google authorization failed. Reconnect Google Drive.'
    throw new DriveError(502, message, tokenResponse.status, tokenResponse.headers.get('retry-after'))
  }
  const token: { access_token?: string } = await tokenResponse.json()
  if (!token.access_token) throw new DriveError(502, 'Google did not return an access token.')
  const query = new URL('https://www.googleapis.com/drive/v3/files')
  query.search = new URLSearchParams({ q: backupQuery, spaces: 'drive', fields: 'nextPageToken,files(id,modifiedTime)', pageSize: '2' }).toString()
  const response = await googleFetch(query, {
    headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    throw new DriveError(502, `Could not find the Drive backup (Google returned ${response.status}).`, response.status, response.headers.get('retry-after'))
  }
  const matches: { files?: Array<{ id?: string; modifiedTime?: string }>; nextPageToken?: string } = await response.json()
  if (!Array.isArray(matches.files) || matches.files.some((file) => !file || typeof file.id !== 'string' || !file.id)) {
    throw new DriveError(502, 'Google returned an invalid backup file list.')
  }
  if (matches.files.length > 1 || matches.nextPageToken) {
    throw new DriveError(409, 'More than one backup file was found in Drive. Resolve the duplicates before continuing.')
  }
  const file = matches.files[0]
  if (file) {
    if (typeof file.id !== 'string' || typeof file.modifiedTime !== 'string' || Number.isNaN(Date.parse(file.modifiedTime))) {
      throw new DriveError(502, 'Google returned invalid backup metadata.')
    }
    return { accessToken: token.access_token, file: { id: file.id, modifiedTime: file.modifiedTime } }
  }
  return { accessToken: token.access_token, file: undefined }
}
