const USE_VERTEX = process.env.USE_VERTEX === '1'
const USE_OPENROUTER = process.env.USE_OPENROUTER === '1'

/** Haiku 4.5, under the id each provider uses for it. */
function haikuForProvider(): string {
  if (USE_OPENROUTER) return 'anthropic/claude-haiku-4.5'
  if (USE_VERTEX) return 'claude-haiku-4-5@20251001'
  return 'claude-haiku-4-5'
}

// Every default is Haiku, so a fresh checkout is cheap to run. Set
// NXFLO_MODEL_PRIMARY to put the orchestrator on a larger model.
const DEFAULT_MODEL = haikuForProvider()

function envModel(name: string, fallback: string): string {
  const value = process.env[name]?.trim()
  return value && value.length > 0 ? value : fallback
}

export const MODELS = {
  // Orchestrator / main chat loop.
  primary: envModel('NXFLO_MODEL_PRIMARY', envModel('NXFLO_MODEL', DEFAULT_MODEL)),
  // Specialists / sub-agents. Haiku unless NXFLO_MODEL_SUBAGENT is set: this does
  // not fall through to the primary, so a larger orchestrator keeps Haiku specialists.
  subagent: envModel('NXFLO_MODEL_SUBAGENT', DEFAULT_MODEL),
  // Compaction stays lean unless explicitly overridden.
  compact: envModel('NXFLO_MODEL_COMPACT', DEFAULT_MODEL),
} as const

export const LIMITS = {
  maxOutputTokens:     8_096,
  contextWindow:       200_000,
  compactThreshold:    0.80,
  compactKeepRecent:   10,
  memoryMaxBytes:      50_000,
  memoryMaxLines:      500,
  fileMemoryMaxBytes:  20_000,
  turnTimeoutMs:       120_000,
  retryMaxAttempts:    10,
  retryBaseDelayMs:    500,
  retryMaxDelayMs:     60_000,
  // Hardening
  wsMaxMessageBytes:   32_768,   // 32KB max WS message
  restRateWindowMs:    60_000,   // 1-minute window
  restRateMaxReqs:     200,      // 200 REST requests/min/IP — workspace dashboards fan out 11+ status calls on mount
} as const
