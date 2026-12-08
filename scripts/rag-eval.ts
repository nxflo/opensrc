/**
 * rag-eval.ts — retrieval quality gate for the doctrine namespace.
 *
 * Runs eval/cases/rag-retrieval.json: each golden query must surface its
 * expected skill_id within the top-3 doctrine matches (gate: >=85% hit rate),
 * and every leak test must return ZERO chunks from its forbidden skill.
 * Exits non-zero on gate failure so it can run in CI after any re-ingest.
 *
 *   bun run scripts/rag-eval.ts
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generateEmbeddings } from '../src/core/storage/embeddings.js'
import { queryVectors } from '../src/core/storage/pinecone.js'

const REPO = new URL('..', import.meta.url).pathname.replace(/\/$/, '')
const GATE = 0.85
const TOP_K = 3

interface EvalFile {
  cases: Array<{ query: string; expect: string }>
  leak_tests: Array<{ query: string; forbidden_skill_id: string; why: string }>
}

// Lives OUTSIDE eval/cases/ on purpose — that directory is the agent eval harness's
// glob, and this golden set is not an agent case (no id/agentType).
const file = JSON.parse(await readFile(join(REPO, 'eval/rag-retrieval.json'), 'utf8')) as EvalFile
const queries = [...file.cases.map((c) => c.query), ...file.leak_tests.map((t) => t.query)]
const vectors = await generateEmbeddings(queries)

let hits = 0
for (let i = 0; i < file.cases.length; i++) {
  const c = file.cases[i]
  const matches = await queryVectors('doctrine', vectors[i], TOP_K)
  const got = matches.map((m) => String(m.metadata?.skill_id ?? '?'))
  const hit = got.includes(c.expect)
  if (hit) hits++
  console.log(`${hit ? 'HIT ' : 'MISS'} "${c.query}" -> [${got.join(', ')}] (want ${c.expect})`)
}

let leakFailures = 0
for (let i = 0; i < file.leak_tests.length; i++) {
  const t = file.leak_tests[i]
  const matches = await queryVectors('doctrine', vectors[file.cases.length + i], 10)
  const leaked = matches.filter((m) => String(m.metadata?.skill_id ?? '') === t.forbidden_skill_id)
  if (leaked.length > 0) {
    leakFailures++
    console.error(`LEAK "${t.query}" surfaced ${leaked.length} chunk(s) of ${t.forbidden_skill_id} — ${t.why}`)
  } else {
    console.log(`OK   leak test: no ${t.forbidden_skill_id} in doctrine`)
  }
}

const rate = hits / file.cases.length
console.log(`\nhit rate: ${hits}/${file.cases.length} (${(rate * 100).toFixed(0)}%) · gate ${GATE * 100}% · leak failures: ${leakFailures}`)
if (rate < GATE || leakFailures > 0) {
  console.error('RETRIEVAL EVAL FAILED')
  process.exit(1)
}
console.log('RETRIEVAL EVAL PASSED')
