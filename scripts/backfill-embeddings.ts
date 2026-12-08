/**
 * backfill-embeddings.ts — embed memory files that missed their fire-and-forget
 * embedding write (Vertex outage, pre-embedding rows, swallowed errors).
 *
 * Dry-run by default: reports the unembedded count per client and total.
 * --apply embeds in batches via the (previously zero-caller) batch path and
 * writes back with updateMemoryEmbedding. Idempotent — embedded rows are
 * never re-embedded. Requires Postgres storage enabled + Vertex ADC.
 *
 *   bun run scripts/backfill-embeddings.ts            # plan
 *   bun run scripts/backfill-embeddings.ts --apply    # embed
 */
import { generateEmbeddings } from '../src/core/storage/embeddings.js'
import {
  countAllUnembeddedMemoryFiles,
  getAllUnembeddedMemoryFiles,
  isPostgresStorageEnabled,
  updateMemoryEmbedding,
} from '../src/core/storage/postgresStorage.js'

const APPLY = process.argv.includes('--apply')
// Vertex caps a batch request at 20K tokens total; memory files run up to
// 8,000 chars (~2,300 tokens), so 8 per batch stays under.
const BATCH = 8

if (!isPostgresStorageEnabled()) {
  console.error('Postgres storage is not enabled (set NXFLO_PG_DSN / DATABASE_URL / PGHOST+PGDATABASE)')
  process.exit(1)
}

let total = await countAllUnembeddedMemoryFiles()
console.log(`unembedded memory files: ${total}`)
if (total === 0) process.exit(0)
if (!APPLY) {
  const preview = await getAllUnembeddedMemoryFiles(20)
  for (const f of preview) console.log(`  ${f.client}/${f.fileName}`)
  if (total > 20) console.log(`  … and ${total - 20} more`)
  console.log('\nPLAN ONLY — re-run with --apply')
  process.exit(0)
}

let embedded = 0
let failed = 0
for (;;) {
  const files = await getAllUnembeddedMemoryFiles(BATCH)
  if (files.length === 0) break
  const vectors = await generateEmbeddings(files.map((f) => f.content))
  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    try {
      await updateMemoryEmbedding(f.client, f.fileName, vectors[i])
      embedded++
    } catch (err) {
      failed++
      console.warn(`  FAILED ${f.client}/${f.fileName}: ${err instanceof Error ? err.message : err}`)
      if (failed > 20) {
        console.error('too many failures — aborting; fix the cause and re-run')
        process.exit(1)
      }
    }
  }
  console.log(`  embedded ${embedded}/${total}`)
}
console.log(`done: ${embedded} embedded, ${failed} failed, ${await countAllUnembeddedMemoryFiles()} remaining`)
process.exit(failed > 0 ? 1 : 0)
