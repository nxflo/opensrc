import type { AgentType } from '../../src/core/agents/types.js'

export interface EvalCaseRubric {
  must_include?: string[]
  must_not_include?: string[]
  tone?: string
  length?: string
  notes?: string
}

export interface EvalCase {
  id: string
  agentType: AgentType
  client: string
  description: string
  prompt: string
  rubric: EvalCaseRubric
  pass_threshold: number
  judge_samples?: number
}

export interface CaseRun {
  case: EvalCase
  output: string
  agentLatencyMs: number
  startedAt: string
  finishedAt: string
  error?: string
}

export interface JudgeVerdict {
  score: number
  reasoning: string
  latencyMs: number
  inputTokens: number
  outputTokens: number
}

export interface CaseResult {
  run: CaseRun
  verdicts: JudgeVerdict[]
  medianScore: number
  passed: boolean
}

export interface BaselineCase {
  medianScore: number
  thresholdPassed: boolean
}

export interface Baseline {
  '$comment'?: string
  generatedAt: string
  tolerance: number
  cases: Record<string, BaselineCase>
}

export type CaseDiffStatus = 'stable' | 'regressed' | 'improved' | 'new' | 'missing'

export interface CaseDiff {
  caseId: string
  current: number
  baseline: number | null
  delta: number
  status: CaseDiffStatus
}
