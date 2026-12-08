export type StorageBackend = 'postgres' | 'filesystem'
export type StorageOperation = 'read' | 'write' | 'delete' | 'list'

export interface StorageOutcome<T> {
  ok: boolean
  backend: StorageBackend | 'none'
  fallbackUsed: boolean
  value?: T
  error?: unknown
}

function shouldLogStorageFallbacks(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.NXFLO_STORAGE_LOG_FALLBACK === '1'
}

function shouldFailFast(): boolean {
  return process.env.NXFLO_STORAGE_STRICT === '1'
}

export interface WithStorageFallbackOptions<T> {
  op: string
  opType: StorageOperation
  client?: string
  allowFallback?: boolean
  postgres?: () => Promise<T>
  filesystem?: () => Promise<T>
}

export async function withStorageFallback<T>({
  op,
  opType,
  client,
  allowFallback = true,
  postgres,
  filesystem,
}: WithStorageFallbackOptions<T>): Promise<StorageOutcome<T>> {
  const strict = shouldFailFast()
  const allowFallbackResolved = allowFallback && !strict
  if (!postgres && !filesystem) {
    return { ok: false, backend: 'none', fallbackUsed: false, error: new Error(`No storage backend configured for ${op}`) }
  }

  if (postgres) {
    try {
      const value = await postgres()
      return { ok: true, backend: 'postgres', fallbackUsed: false, value }
    } catch (error) {
      const warning = {
        op,
        opType,
        client,
        backend: 'postgres',
        error: error instanceof Error ? error.message : String(error),
      }
      if (shouldLogStorageFallbacks()) {
        console.warn('[storage-fallback] postgres failed', JSON.stringify(warning))
      }
      if (!allowFallbackResolved || !filesystem) {
        if (strict) throw error
        return { ok: false, backend: 'postgres', fallbackUsed: false, error }
      }
    }
  }

  if (filesystem) {
    try {
      const value = await filesystem()
      return { ok: true, backend: 'filesystem', fallbackUsed: Boolean(postgres), value }
    } catch (error) {
      if (shouldLogStorageFallbacks()) {
        const warning = {
          op,
          opType,
          client,
          backend: 'filesystem',
          error: error instanceof Error ? error.message : String(error),
        }
        console.warn('[storage-fallback] filesystem failed', JSON.stringify(warning))
      }
      if (strict) throw error
      return { ok: false, backend: 'filesystem', fallbackUsed: Boolean(postgres), error }
    }
  }

  const finalError = new Error(`Storage backend exhausted for ${op}`)
  if (strict) throw finalError
  return { ok: false, backend: 'none', fallbackUsed: Boolean(postgres), error: finalError }
}
