import { existsSync } from 'fs'
import { readdir, readFile, stat } from 'fs/promises'
import { join } from 'path'
import { LIMITS } from '../../shared/config/constants.js'
import { getMemoryDir } from './clientMemory.js'
import {
  isPostgresStorageEnabled,
  listMemoryFilesFromDb,
  searchMemoryByVector,
  countUnembeddedMemoryFiles,
} from '../storage/postgresStorage.js'
import { generateEmbedding } from '../storage/embeddings.js'

interface ScoredMemoryFile {
  fileName: string
  content: string
  score: number
  updatedAtMs: number
}

export async function estimateClientMemoryBytes(client: string): Promise<number> {
  if (isPostgresStorageEnabled()) {
    try {
      const files = await listMemoryFilesFromDb(client)
      return files.reduce((sum, file) => sum + file.content.length, 0)
    } catch {
      // Fallback to filesystem estimation if Postgres is unavailable.
    }
  }

  const memDir = getMemoryDir(client)
  if (!existsSync(memDir)) return 0

  let files: string[] = []
  try {
    files = await readdir(memDir)
  } catch {
    return 0
  }

  let total = 0
  for (const fileName of files) {
    if (!fileName.endsWith('.md')) continue
    try {
      const info = await stat(join(memDir, fileName))
      total += info.size
    } catch {
      // Ignore files removed/rotated while scanning.
    }
  }

  return total
}

function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map(token => token.trim())
    .filter(token => token.length >= 3)
}

function countOccurrences(text: string, needle: string): number {
  if (!needle) return 0
  let count = 0
  let start = 0
  while (true) {
    const idx = text.indexOf(needle, start)
    if (idx === -1) break
    count += 1
    start = idx + needle.length
  }
  return count
}

function scoreFile(fileName: string, content: string, queryTerms: string[], updatedAtMs: number): number {
  const haystack = `${fileName}\n${content}`.toLowerCase()
  let termScore = 0
  for (const term of queryTerms) {
    termScore += countOccurrences(haystack, term)
  }

  const ageDays = Math.max(0, (Date.now() - updatedAtMs) / (1000 * 60 * 60 * 24))
  const recencyScore = 1 / (1 + ageDays / 30)

  return (termScore * 4) + recencyScore
}

export async function loadRelevantMemory(
  client: string,
  query: string,
  maxBytes = LIMITS.memoryMaxBytes,
): Promise<string> {
  if (isPostgresStorageEnabled()) {
    try {
      // Try vector search first if embeddings exist
      const unembedded = await countUnembeddedMemoryFiles(client)
      const files = await listMemoryFilesFromDb(client)
      const totalFiles = files.filter(f => f.fileName !== 'MEMORY.md').length
      const embeddedRatio = totalFiles > 0 ? (totalFiles - unembedded) / totalFiles : 0

      if (embeddedRatio > 0.5 && query.trim().length > 0) {
        // Majority embedded — use vector search
        try {
          const queryEmbedding = await generateEmbedding(query)
          const vectorResults = await searchMemoryByVector(client, queryEmbedding, 10, 0.2)

          if (vectorResults.length > 0) {
            const indexFile = files.find(file => file.fileName === 'MEMORY.md')
            const index = indexFile?.content ? indexFile.content : `# ${client} Memory`
            let out = `## Brand Memory Index\n${index}\n\n`
            const maxLines = LIMITS.memoryMaxLines

            for (const entry of vectorResults) {
              const block = `## ${entry.fileName.replace('.md', '')} (relevance: ${(entry.score * 100).toFixed(0)}%)\n${entry.content}\n\n`
              if ((out + block).length > maxBytes) break
              const nextLines = (out + block).split('\n').length
              if (nextLines > maxLines) break
              out += block
            }

            const trimmed = out.trim()
            if (trimmed) return trimmed
          }
        } catch {
          // Vector search failed — fall back to keyword scoring below
        }
      }

      // Keyword fallback
      const queryTerms = tokenizeQuery(query)
      const scored: ScoredMemoryFile[] = files
        .filter(file => file.fileName !== 'MEMORY.md')
        .map(file => {
          const updatedAtMs = Date.parse(file.updatedAt) || 0
          const score = scoreFile(file.fileName, file.content, queryTerms, updatedAtMs)
          return {
            fileName: file.fileName,
            content: file.content,
            score,
            updatedAtMs,
          }
        })

      scored.sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score
        return b.updatedAtMs - a.updatedAtMs
      })

      const indexFile = files.find(file => file.fileName === 'MEMORY.md')
      const index = indexFile?.content ? indexFile.content : `# ${client} Memory`

      let out = `## Brand Memory Index\n${index}\n\n`
      const maxLines = LIMITS.memoryMaxLines

      for (const entry of scored) {
        const block = `## ${entry.fileName.replace('.md', '')}\n${entry.content}\n\n`
        if ((out + block).length > maxBytes) break
        const nextLines = (out + block).split('\n').length
        if (nextLines > maxLines) break
        out += block
      }

      const trimmed = out.trim()
      if (!trimmed) return ''
      return trimmed
    } catch {
      // Fallback to filesystem memory in mixed mode.
    }
  }

  const memDir = getMemoryDir(client)
  if (!existsSync(memDir)) return ''

  const indexPath = join(memDir, 'MEMORY.md')
  const index = existsSync(indexPath) ? await readFile(indexPath, 'utf-8') : ''

  const queryTerms = tokenizeQuery(query)
  const files = await readdir(memDir)
  const scored: ScoredMemoryFile[] = []

  for (const fileName of files) {
    if (fileName === 'MEMORY.md' || !fileName.endsWith('.md')) continue
    const path = join(memDir, fileName)
    try {
      const [content, stats] = await Promise.all([
        readFile(path, 'utf-8'),
        stat(path),
      ])
      const updatedAtMs = stats.mtimeMs
      const score = scoreFile(fileName, content, queryTerms, updatedAtMs)
      scored.push({ fileName, content, score, updatedAtMs })
    } catch {
      // File may disappear during scan; skip it.
      continue
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    return b.updatedAtMs - a.updatedAtMs
  })

  let out = `## Brand Memory Index\n${index}\n\n`
  const maxLines = LIMITS.memoryMaxLines

  for (const entry of scored) {
    const block = `## ${entry.fileName.replace('.md', '')}\n${entry.content}\n\n`
    if ((out + block).length > maxBytes) break
    const nextLines = (out + block).split('\n').length
    if (nextLines > maxLines) break
    out += block
  }

  const trimmed = out.trim()
  if (!trimmed) return ''
  return trimmed
}
