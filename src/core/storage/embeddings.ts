/**
 * Vector embeddings for semantic memory search.
 * Uses Vertex AI text-embedding-005 for embedding generation.
 * Stores embeddings in PostgreSQL via pgvector.
 */

import { requireVertexProject } from '../../shared/config/deployment.js'

const VERTEX_REGION = process.env.VERTEX_REGION ?? 'us-east5'
const EMBEDDING_MODEL = 'text-embedding-005'
const EMBEDDING_DIMENSIONS = 768

function embeddingEndpoint(): string {
  return `https://${VERTEX_REGION}-aiplatform.googleapis.com/v1/projects/${requireVertexProject()}/locations/${VERTEX_REGION}/publishers/google/models/${EMBEDDING_MODEL}:predict`
}

// ── Schema ────────────────────────────────────────────────────────────

export const EMBEDDING_SCHEMA_SQL = `
ALTER TABLE nxflo_memory_files
  ADD COLUMN IF NOT EXISTS embedding vector(${EMBEDDING_DIMENSIONS}),
  ADD COLUMN IF NOT EXISTS embedded_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_nxflo_memory_embedding
  ON nxflo_memory_files USING ivfflat (embedding vector_cosine_ops)
  WITH (lists = 20);
`

// ── Get access token via metadata server (Cloud Run) or ADC ──────────

async function getAccessToken(): Promise<string> {
  // Try metadata server first (Cloud Run)
  try {
    const res = await fetch(
      'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
      { headers: { 'Metadata-Flavor': 'Google' }, signal: AbortSignal.timeout(2_000) },
    )
    if (res.ok) {
      const data = await res.json() as { access_token: string }
      return data.access_token
    }
  } catch {
    // Not on Cloud Run — try gcloud ADC
  }

  // Fall back to gcloud CLI token for local dev
  const proc = Bun.spawnSync(['gcloud', 'auth', 'print-access-token'], { stderr: 'pipe' })
  const token = new TextDecoder().decode(proc.stdout).trim()
  if (!token) throw new Error('Could not get access token for Vertex AI embeddings.')
  return token
}

// ── Generate embeddings ───────────────────────────────────────────────

export async function generateEmbedding(text: string): Promise<number[]> {
  const endpoint = embeddingEndpoint()
  const token = await getAccessToken()

  // Truncate to ~8000 chars (~2000 tokens) to stay within model limits
  const truncated = text.length > 8000 ? text.slice(0, 8000) : text

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      instances: [{ content: truncated }],
      parameters: { outputDimensionality: EMBEDDING_DIMENSIONS },
    }),
    signal: AbortSignal.timeout(15_000),
  })

  if (!res.ok) {
    const err = await res.text().catch(() => '')
    throw new Error(`Vertex AI embedding failed: HTTP ${res.status} ${err.slice(0, 200)}`)
  }

  const data = await res.json() as {
    predictions: Array<{ embeddings: { values: number[] } }>
  }

  const values = data.predictions?.[0]?.embeddings?.values
  if (!values || values.length === 0) {
    throw new Error('Vertex AI returned no embedding values.')
  }

  return values
}

export async function generateEmbeddings(texts: string[]): Promise<number[][]> {
  const endpoint = embeddingEndpoint()
  const token = await getAccessToken()

  const instances = texts.map(text => ({
    content: text.length > 8000 ? text.slice(0, 8000) : text,
  }))

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      instances,
      parameters: { outputDimensionality: EMBEDDING_DIMENSIONS },
    }),
    signal: AbortSignal.timeout(30_000),
  })

  if (!res.ok) {
    const err = await res.text().catch(() => '')
    throw new Error(`Vertex AI batch embedding failed: HTTP ${res.status} ${err.slice(0, 200)}`)
  }

  const data = await res.json() as {
    predictions: Array<{ embeddings: { values: number[] } }>
  }

  return data.predictions.map(p => p.embeddings.values)
}
