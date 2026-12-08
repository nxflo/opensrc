/**
 * knowledge.ts — retrieve_knowledge: semantic search over the nxflo-knowledge
 * Pinecone index (RAG/skill-parity plan Phase 2).
 *
 * Namespace authorization is derived from ToolContext ONLY — the model can ask
 * for a scope, but the namespaces actually queried are:
 *   every workspace:            doctrine  + client-<ctx.client>
 *   the nxflo founder workspace: + vault   (founder/platform-only corpus)
 * A client workspace can never reach `vault` or another client's namespace,
 * regardless of input. Read-only, concurrency-safe, no approval gate.
 *
 * The scoping + query live in src/core/knowledge/retrieval.ts so the Lane A
 * retrieval endpoint enforces the identical rule.
 */
import { z } from 'zod'
import { defineTool, toolError, toolOk } from './types.js'
import { namespacesFor, renderHits, retrieveKnowledge, DEFAULT_TOP_K, MAX_TOP_K } from '../knowledge/retrieval.js'

export const retrieveKnowledgeTool = defineTool({
  name: 'retrieve_knowledge',
  description:
    'Semantic search over the nxflo knowledge index: paid-search/CRO/copy doctrine ' +
    '(how to diagnose, audit, and run marketing operations) plus this workspace\'s own corpus. ' +
    'Use before diagnosing ad performance, planning a campaign, auditing search terms, or ' +
    'writing client copy — the doctrine encodes the house playbooks. Returns the most relevant ' +
    'passages with their sources.',
  inputSchema: z.object({
    query: z.string().min(3).describe('What you need to know, phrased as a question or topic'),
    scope: z.enum(['doctrine', 'client', 'all']).optional()
      .describe('doctrine = shared playbooks only; client = this workspace\'s corpus only; all (default) = both'),
    topK: z.number().int().min(1).max(MAX_TOP_K).optional().describe(`Results per namespace (default ${DEFAULT_TOP_K})`),
  }),
  isReadOnly: () => true,
  isConcurrencySafe: () => true,
  execute: async (input, ctx) => {
    // `founder: true` here is safe: namespacesFor only adds `vault` when ctx.client is the
    // nxflo workspace itself, and ctx.client comes from the authenticated session, not the model.
    const namespaces = namespacesFor(ctx.client, input.scope ?? 'all', true)
    let hits
    try {
      hits = await retrieveKnowledge(namespaces, input.query, input.topK ?? DEFAULT_TOP_K)
    } catch (err) {
      return toolError(`knowledge retrieval unavailable (embedding failed): ${err instanceof Error ? err.message : err}`)
    }
    if (hits.length === 0) {
      return toolOk('No relevant knowledge found. Answer from your own context, and say so.')
    }
    return toolOk(renderHits(hits))
  },
})
