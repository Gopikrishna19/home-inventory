export type Cabinet = {
  id: string
  name: string
  notes: string | null
  defaultListName: string
  _count?: { items: number }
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

export async function request<Result>(path: string, options?: RequestInit): Promise<Result> {
  const response = await fetch(`/api${path}`, {
    ...options,
    headers: options?.body ? { 'Content-Type': 'application/json', ...options.headers } : options?.headers,
  })
  if (!response.ok) {
    const body: { message?: string } = await response.json().catch(() => ({}))
    throw new Error(body.message ?? `Request failed (${response.status}).`)
  }
  if (response.status === 204) return undefined as Result
  return response.json() as Promise<Result>
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong.'
}
