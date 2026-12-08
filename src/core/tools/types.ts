import type Anthropic from '@anthropic-ai/sdk'
import { z } from 'zod'

export interface ToolContext {
  client: string
  idempotencyKey?: string
  workflowRunIdempotencyKey?: string
  workflowNodeIdempotencyKey?: string
  workflowRunId?: string
  workflowNodeId?: string
  signal?: AbortSignal
}

export interface ToolResult<TData = unknown> {
  ok: boolean
  content: string
  data?: TData
}

export type ToolExecutionOutput<TData = unknown> =
  | ToolResult<TData>
  | string
  | null
  | undefined

export interface MarketingTool<TInput extends Record<string, unknown> = Record<string, unknown>> {
  name: string
  description: string
  inputSchema: z.ZodType<TInput>
  execute: (input: TInput, ctx: ToolContext) => Promise<ToolExecutionOutput> | ToolExecutionOutput
  isConcurrencySafe: (input: TInput) => boolean
  isReadOnly: (input: TInput) => boolean
  toAnthropicTool: () => Anthropic.Tool
}

interface ToolDefinition<TInput extends Record<string, unknown>> {
  name: string
  description: string
  inputSchema: z.ZodType<TInput>
  execute: (input: TInput, ctx: ToolContext) => Promise<ToolExecutionOutput> | ToolExecutionOutput
  isConcurrencySafe?: (input: TInput) => boolean
  isReadOnly?: (input: TInput) => boolean
}

export function toolOk<TData = unknown>(content: string, data?: TData): ToolResult<TData> {
  return { ok: true, content, data }
}

export function toolError<TData = unknown>(content: string, data?: TData): ToolResult<TData> {
  return { ok: false, content, data }
}

export function normalizeToolResult(output: ToolExecutionOutput): ToolResult {
  if (typeof output === 'string') return toolOk(output)
  if (output && typeof output === 'object' && typeof output.ok === 'boolean' && typeof output.content === 'string') {
    return output as ToolResult
  }
  if (output === null || output === undefined) return toolOk('Done.')
  return toolOk(String(output))
}

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? issue.path.join('.') : 'input'
      return `${path}: ${issue.message}`
    })
    .join('; ')
}

export function defineTool<TInput extends Record<string, unknown>>(
  definition: ToolDefinition<TInput>,
): MarketingTool<TInput> {
  return {
    ...definition,
    isConcurrencySafe: definition.isConcurrencySafe ?? (() => false),
    isReadOnly: definition.isReadOnly ?? (() => false),
    toAnthropicTool: () => ({
      name: definition.name,
      description: definition.description,
      input_schema: (() => {
        const schema = z.toJSONSchema(definition.inputSchema) as Record<string, unknown>
        delete schema.$schema
        return schema as Anthropic.Tool.InputSchema
      })(),
    }),
  }
}
