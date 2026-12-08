import Anthropic from '@anthropic-ai/sdk'
import type { EvalCase, JudgeVerdict } from './types.js'

const JUDGE_MODEL = process.env.USE_OPENROUTER === '1'
  ? 'anthropic/claude-haiku-4.5'
  : 'claude-haiku-4-5'

function buildJudgePrompt(evalCase: EvalCase, output: string): string {
  const r = evalCase.rubric
  const parts: string[] = []
  parts.push('You are grading an AI agent output against a rubric. Be strict but fair.')
  parts.push('')
  parts.push(`Case: ${evalCase.id}`)
  parts.push(`Description: ${evalCase.description}`)
  parts.push('')
  parts.push('Rubric:')
  if (r.must_include?.length) parts.push(`- MUST include (all): ${JSON.stringify(r.must_include)}`)
  if (r.must_not_include?.length) parts.push(`- MUST NOT include (any): ${JSON.stringify(r.must_not_include)}`)
  if (r.tone) parts.push(`- Tone: ${r.tone}`)
  if (r.length) parts.push(`- Length: ${r.length}`)
  if (r.notes) parts.push(`- Notes: ${r.notes}`)
  parts.push('')
  parts.push('Agent output:')
  parts.push('---')
  parts.push(output)
  parts.push('---')
  parts.push('')
  parts.push('Respond ONLY in this exact format, no prose before or after:')
  parts.push('SCORE: <number between 0 and 1, two decimal places>')
  parts.push('REASON: <one or two sentences>')
  return parts.join('\n')
}

function parseVerdict(raw: string): { score: number; reasoning: string } {
  const scoreMatch = raw.match(/SCORE:\s*([0-9.]+)/i)
  const reasonMatch = raw.match(/REASON:\s*([\s\S]+)/i)
  const score = scoreMatch ? Math.max(0, Math.min(1, parseFloat(scoreMatch[1]))) : 0
  const reasoning = reasonMatch ? reasonMatch[1].trim() : raw.trim()
  return { score, reasoning }
}

export async function judgeOnce(
  anthropic: Anthropic,
  evalCase: EvalCase,
  output: string,
): Promise<JudgeVerdict> {
  const start = Date.now()
  const response = await anthropic.messages.create({
    model: JUDGE_MODEL,
    max_tokens: 512,
    messages: [{ role: 'user', content: buildJudgePrompt(evalCase, output) }],
  })
  const text = response.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map(b => b.text)
    .join('')
  const { score, reasoning } = parseVerdict(text)
  return {
    score,
    reasoning,
    latencyMs: Date.now() - start,
    inputTokens: response.usage.input_tokens,
    outputTokens: response.usage.output_tokens,
  }
}

export async function judgeWithSamples(
  anthropic: Anthropic,
  evalCase: EvalCase,
  output: string,
  samples = 3,
): Promise<JudgeVerdict[]> {
  const verdicts: JudgeVerdict[] = []
  for (let i = 0; i < samples; i++) {
    verdicts.push(await judgeOnce(anthropic, evalCase, output))
  }
  return verdicts
}

export function median(scores: number[]): number {
  if (scores.length === 0) return 0
  const sorted = [...scores].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid]
}
