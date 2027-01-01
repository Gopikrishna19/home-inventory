export type Cabinet = {
  id: string
  name: string
  notes: string | null
  defaultListName: string
  _count?: { doors: number; items: number }
}

export type Door = {
  id: string
  label: string
  cabinetId: string
}

export type Item = {
  id: string
  name: string
  notes: string | null
  quantity: number
  cabinetId: string
  doorId: string | null
  door: Door | null
  cabinet: Cabinet
  updatedAt: string
}

export type CabinetDetail = Cabinet & { doors: Door[]; items: Item[] }
export type CabinetInput = { name: string; notes: string | null }
export type ItemInput = CabinetInput & { quantity: number; cabinetId: string; doorId?: string | null }

export type AppSession = { homeName: string; userName: string | null; admin: boolean; recovery?: boolean; recoveryError?: string | null; completed?: boolean }
export type AccessStatus = 'pending' | 'approved' | 'rejected'
export type AccessUser = { id: string; name: string; status: AccessStatus; createdAt: string }
export type GoogleConnection = { configured: boolean; connected: boolean; clientId: string; account: string | null }
export type BackupStatus = {
  enabled: boolean
  uploadLimitMiB: number
  connected: boolean
  pending: boolean
  inProgress: boolean
  lastSuccessAt: string | null
  lastError: string | null
  syncState: 'checking' | 'disconnected' | 'ready' | 'conflict' | 'unavailable'
  syncError: string | null
  remoteFile: { id: string; modifiedTime: string } | null
}

export const signedOutEvent = 'signed-out'

export async function request<Result>(path: string, options?: RequestInit): Promise<Result> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: options?.body ? { 'Content-Type': 'application/json', ...options.headers } : options?.headers,
  })
  if (!response.ok) {
    // Lets the app show the right sign-in screen once a session expires or is revoked.
    if (response.status === 401 && path !== '/admin/login') window.dispatchEvent(new Event(signedOutEvent))
    const body: { message?: string } = await response.json().catch(() => ({}))
    throw new Error(body.message ?? `Request failed (${response.status}).`)
  }
  if (response.status === 204) return undefined as Result
  return response.json() as Promise<Result>
}

export async function downloadFile(path: string, filename: string): Promise<void> {
  const response = await fetch(`/api${path}`)
  if (!response.ok) {
    if (response.status === 401 && path !== '/admin/login') window.dispatchEvent(new Event(signedOutEvent))
    const body: { message?: string } = await response.json().catch(() => ({}))
    throw new Error(body.message ?? `Request failed (${response.status}).`)
  }
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.hidden = true
  link.href = url
  link.download = filename
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}
