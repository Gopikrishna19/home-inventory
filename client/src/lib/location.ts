import { request, type CabinetDetail } from './api'

export type Location = { cabinetId: string; doorId: string | null }

export async function createLink({ cabinetId, doorId }: Location): Promise<string> {
  const { code } = await request<{ code: string }>('/links', { method: 'POST', body: JSON.stringify({ cabinetId, doorId }) })
  // Kept short so the QR code stays at its smallest size (14 characters).
  return `hmi://${code}`
}

export function parseCode(text: string): string | null {
  return /^hmi:\/\/([\w-]{8})$/.exec(text.trim())?.[1] ?? null
}

export function resolveCode(code: string): Promise<Location> {
  return request<Location>(`/links/${encodeURIComponent(code)}`)
}

export async function findLocation({ cabinetId, doorId }: Location): Promise<CabinetDetail> {
  const cabinet = await request<CabinetDetail>(`/cabinets/${encodeURIComponent(cabinetId)}`)
  if (doorId && !cabinet.doors.some((door) => door.id === doorId)) throw new Error('That door no longer exists.')
  return cabinet
}

export function listElementId(doorId: string | null): string {
  return `list-${doorId ?? 'default'}`
}

export function focusList(doorId: string | null) {
  const card = document.getElementById(listElementId(doorId))
  if (!card) return
  card.scrollIntoView({ block: 'center', behavior: 'smooth' })
  card.classList.remove('scanned')
  void card.offsetWidth // restarts the highlight animation
  card.classList.add('scanned')
}
