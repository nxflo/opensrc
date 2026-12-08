export const MEMORY_CATEGORY = {
  brand: 'brand',
  audience: 'audience',
  campaign: 'campaign',
  reference: 'reference',
} as const

export type MemoryCategory = (typeof MEMORY_CATEGORY)[keyof typeof MEMORY_CATEGORY]

const MAX_MEMORY_FILE_NAME_LENGTH = 120

export const MEMORY_CATEGORIES = Object.values(MEMORY_CATEGORY)

export function isMemoryCategory(value: string): value is MemoryCategory {
  return (MEMORY_CATEGORIES as readonly string[]).includes(value)
}

export function normalizeMemoryCategory(value: string | undefined): MemoryCategory | null {
  if (!value) return null
  const normalized = value.trim().toLowerCase()
  return isMemoryCategory(normalized) ? normalized : null
}

export function normalizeMemoryFileId(raw: string, fallback: string): string {
  const normalized = raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\n\r]/g, ' ')
    .replace(/[^a-z0-9 _.-]/g, '')
    .trim()
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[_\.-]+|[_\.-]+$/g, '')
    .replace(/\.md$/i, '')

  if (!normalized) return fallback.slice(0, MAX_MEMORY_FILE_NAME_LENGTH)
  return normalized.slice(0, MAX_MEMORY_FILE_NAME_LENGTH)
}
