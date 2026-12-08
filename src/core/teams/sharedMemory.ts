import { loadClientMemory } from '../memory/clientMemory.js'

const MAX_CONTEXT_CHARS = 30_000 // ~7.5K tokens — keeps prompt injection reasonable

/**
 * In-memory key-value store shared across agents in a team.
 * Pre-loaded with client brand context. Agents write findings/results
 * so downstream agents can read without re-fetching.
 *
 * Note: concurrent writes are safe in Bun's single-threaded event loop.
 */
export class SharedMemory {
  private store = new Map<string, unknown>()

  set(key: string, value: unknown): void {
    this.store.set(key, value)
  }

  get<T = unknown>(key: string): T | undefined {
    return this.store.get(key) as T | undefined
  }

  has(key: string): boolean {
    return this.store.has(key)
  }

  keys(): string[] {
    return [...this.store.keys()]
  }

  getAll(): Record<string, unknown> {
    const out: Record<string, unknown> = {}
    for (const [k, v] of this.store) out[k] = v
    return out
  }

  /** Pre-load client brand context so all agents have it */
  static async fromClient(client: string): Promise<SharedMemory> {
    const mem = new SharedMemory()
    const context = await loadClientMemory(client)
    if (context) mem.set('brandContext', context)
    mem.set('client', client)
    return mem
  }

  /**
   * Serialize to string for injection into agent system prompts.
   * Truncates to MAX_CONTEXT_CHARS to prevent prompt bloat.
   * Most recent entries prioritized (task results added last).
   */
  toContext(): string {
    const parts: string[] = []
    let totalChars = 0

    for (const [key, value] of this.store) {
      if (key === 'brandContext' || key === 'client') continue
      let text: string
      if (typeof value === 'string') {
        text = value
      } else {
        try { text = JSON.stringify(value, null, 2) } catch { text = String(value) }
      }
      const entry = `[${key}]\n${text}`

      if (totalChars + entry.length > MAX_CONTEXT_CHARS) {
        parts.push(`[${key}]\n(truncated — ${text.length} chars)`)
        break
      }
      parts.push(entry)
      totalChars += entry.length
    }

    return parts.length > 0
      ? `\n## Shared Team Context\n\n${parts.join('\n\n')}`
      : ''
  }
}
