import type Anthropic from '@anthropic-ai/sdk'
import type { MarketingTool, ToolContext, ToolResult } from './types.js'
import { formatZodError, normalizeToolResult, toolError } from './types.js'

export class ToolRegistry {
  private readonly tools = new Map<string, MarketingTool<Record<string, unknown>>>()
  private readonly aliases = new Map<string, string>()

  register<TInput extends Record<string, unknown>>(tool: MarketingTool<TInput>): this {
    if (this.tools.has(tool.name)) {
      throw new Error(`Tool already registered: ${tool.name}`)
    }
    this.tools.set(tool.name, tool as MarketingTool<Record<string, unknown>>)
    return this
  }

  /** Register a legacy name that resolves to an existing tool */
  alias(legacyName: string, canonicalName: string): this {
    this.aliases.set(legacyName, canonicalName)
    return this
  }

  private resolve(name: string): string {
    return this.aliases.get(name) ?? name
  }

  get(name: string): MarketingTool<Record<string, unknown>> | undefined {
    return this.tools.get(this.resolve(name))
  }

  getAll(): MarketingTool<Record<string, unknown>>[] {
    return Array.from(this.tools.values())
  }

  getAnthropicTools(): Anthropic.Tool[] {
    return this.getAll().map((tool) => tool.toAnthropicTool())
  }

  async dispatch(name: string, input: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
    const tool = this.tools.get(this.resolve(name))
    if (!tool) {
      return toolError(`Unknown tool: ${name}`)
    }

    const parsed = tool.inputSchema.safeParse(input)
    if (!parsed.success) {
      return toolError(`Invalid input for ${name}: ${formatZodError(parsed.error)}`)
    }

    const output = await tool.execute(parsed.data, ctx)
    return normalizeToolResult(output)
  }

  isConcurrencySafe(name: string, input: Record<string, unknown>): boolean {
    const parsed = this.parseInput(name, input)
    if (!parsed) return false
    const { tool, data } = parsed
    return tool.isConcurrencySafe(data)
  }

  isReadOnly(name: string, input: Record<string, unknown>): boolean {
    const parsed = this.parseInput(name, input)
    if (!parsed) return false
    const { tool, data } = parsed
    return tool.isReadOnly(data)
  }

  private parseInput(name: string, input: Record<string, unknown>): { tool: MarketingTool<Record<string, unknown>>; data: Record<string, unknown> } | null {
    const tool = this.tools.get(this.resolve(name))
    if (!tool) return null
    const parsed = tool.inputSchema.safeParse(input)
    if (!parsed.success) return null
    return { tool, data: parsed.data }
  }
}

