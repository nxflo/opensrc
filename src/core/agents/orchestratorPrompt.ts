/**
 * orchestratorPrompt.ts — load the orchestrator persona from a markdown spec.
 *
 * Source of truth: agents/configs/orchestrator.md (drafted April 2026, wired in
 * the agent harness rewire). Frontmatter is descriptive — the prompt body is
 * what flows into the live system prompt for `coordinator: true` chat turns.
 *
 * Caches the parsed body on first read since the file doesn't change at
 * runtime. Pass an explicit path for tests.
 */
import { readFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const MODULE_FILE = fileURLToPath(import.meta.url)
// src/core/agents/orchestratorPrompt.ts → repo root is three levels up.
const REPO_ROOT = resolve(dirname(MODULE_FILE), '..', '..', '..')
const DEFAULT_PATH = join(REPO_ROOT, 'agents', 'configs', 'orchestrator.md')

let cachedBody: string | null = null

function stripFrontmatter(raw: string): string {
  const fmMatch = raw.match(/^---\n[\s\S]*?\n---\n?/)
  return fmMatch ? raw.slice(fmMatch[0].length).trimStart() : raw
}

/**
 * Read the orchestrator persona body. Strips YAML frontmatter, returns the
 * markdown prose that becomes the orchestrator's runtime system prompt.
 *
 * Falls back to a minimal built-in prompt if the file is missing — the daemon
 * stays runnable for ops where the agents/configs directory hasn't been
 * synced (CLI, MCP, certain test contexts).
 */
export async function loadOrchestratorPromptBody(path: string = DEFAULT_PATH): Promise<string> {
  if (cachedBody !== null && path === DEFAULT_PATH) return cachedBody

  try {
    const raw = await readFile(path, 'utf-8')
    const body = stripFrontmatter(raw).trim()
    if (path === DEFAULT_PATH) cachedBody = body
    return body
  } catch {
    return FALLBACK_ORCHESTRATOR_PROMPT
  }
}

/**
 * Bust the cache. Test-only — production reads once at boot.
 */
export function resetOrchestratorPromptCache(): void {
  cachedBody = null
}

const FALLBACK_ORCHESTRATOR_PROMPT = `You are the NXFLO orchestrator. You coordinate specialist agents and synthesize their output.

- Single specialist work → call the \`agent\` tool with the matching \`agentType\`.
- Multi-specialist work with dependencies → call the \`team\` tool with a task graph.
- Trivial direct ops (status checks, simple saves) → call the tool directly.

Specialists never write to external systems on their own. When a specialist proposes a write, present the plan to the user and only re-invoke with \`confirmedWrite: true\` after the user explicitly confirms.`.trim()
