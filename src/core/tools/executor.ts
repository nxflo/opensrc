import type Anthropic from '@anthropic-ai/sdk'

export interface ExecuteToolBatchOptions<TResult> {
  toolUses: Anthropic.ToolUseBlock[]
  isConcurrencySafe: (toolUse: Anthropic.ToolUseBlock) => boolean
  execute: (toolUse: Anthropic.ToolUseBlock, index: number) => Promise<TResult>
  maxParallel?: number
}

export async function executeToolBatch<TResult>(opts: ExecuteToolBatchOptions<TResult>): Promise<TResult[]> {
  const maxParallel = Math.max(1, opts.maxParallel ?? 10)
  const out = new Array<TResult>(opts.toolUses.length)

  let i = 0
  while (i < opts.toolUses.length) {
    const current = opts.toolUses[i]
    if (!current) break

    if (!opts.isConcurrencySafe(current)) {
      out[i] = await opts.execute(current, i)
      i += 1
      continue
    }

    const batchStart = i
    while (i < opts.toolUses.length) {
      const next = opts.toolUses[i]
      if (!next || !opts.isConcurrencySafe(next)) break
      i += 1
    }

    const batch = opts.toolUses
      .slice(batchStart, i)
      .map((toolUse, offset) => ({ toolUse, index: batchStart + offset }))

    for (let j = 0; j < batch.length; j += maxParallel) {
      const chunk = batch.slice(j, j + maxParallel)
      const chunkResults = await Promise.all(
        chunk.map(async ({ toolUse, index }) => ({ index, result: await opts.execute(toolUse, index) }))
      )
      for (const item of chunkResults) {
        out[item.index] = item.result
      }
    }
  }

  return out
}
