import { request, type CabinetDetail } from './api'

const prefix = 'inventory://home.shelf/'

export type Location = { cabinetId: string; doorId: string | null }

export function buildLocation({ cabinetId, doorId }: Location): string {
  const params = new URLSearchParams({ cabinet: cabinetId })
  if (doorId) params.set('door', doorId)
  return `${prefix}?${params}`
}

export function parseLocation(text: string): Location | null {
  const value = text.trim()
  if (!value.startsWith(`${prefix}?`)) return null
  const params = new URLSearchParams(value.slice(prefix.length))
  const cabinetId = params.get('cabinet')
  return cabinetId ? { cabinetId, doorId: params.get('door') } : null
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
