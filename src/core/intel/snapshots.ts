import { mkdir, writeFile } from 'fs/promises'
import { join } from 'path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'
import { saveContentInDb } from '../storage/postgres/content.js'
import { isPostgresStorageEnabled } from '../storage/postgres/connection.js'

export interface GeoSnapshotPayload {
  market: string
  vertical: string
  capturedAt: string
  view?: {
    center?: [number, number]
    zoom?: number
    baseLayer?: string
    visibleLayers?: string[]
  }
  stats?: Record<string, unknown>
  notes?: string
  /** Optional embedded data (Voronoi, dealers list, etc.) — compressed only on opt-in. */
  embedded?: Record<string, unknown>
}

export interface SaveGeoSnapshotInput {
  client: string
  name: string
  payload: GeoSnapshotPayload
  notes?: string
}

export interface SavedGeoSnapshot {
  id: string
  name: string
  type: 'geo_snapshot'
  savedAt: string
}

function ulid(): string {
  // Lightweight ULID-ish: timestamp + random suffix. Sortable by time.
  const time = Date.now().toString(36).padStart(10, '0')
  const rand = Math.random().toString(36).slice(2, 10)
  return `geo_${time}_${rand}`
}

export async function saveGeoSnapshot(input: SaveGeoSnapshotInput): Promise<SavedGeoSnapshot> {
  const id = ulid()
  const savedAt = new Date().toISOString()
  if (isPostgresStorageEnabled()) {
    await saveContentInDb(input.client, id, {
      name: input.name,
      type: 'geo_snapshot',
      content: JSON.stringify(input.payload),
      notes: input.notes,
      savedAt,
    })
  } else {
    const dir = join(getNxfloHomeDir(), 'clients', input.client, 'library')
    await mkdir(dir, { recursive: true })
    const safeName = input.name.replace(/[^A-Za-z0-9._-]+/g, '-').slice(0, 80)
    const file = join(dir, `${savedAt.replace(/[:.]/g, '-')}_${id}_${safeName}.json`)
    await writeFile(file, JSON.stringify({ id, name: input.name, type: 'geo_snapshot', payload: input.payload, notes: input.notes, savedAt }, null, 2))
  }
  return { id, name: input.name, type: 'geo_snapshot', savedAt }
}
