import type Anthropic from '@anthropic-ai/sdk'
import type { ToolContext, ToolResult } from '../tools/types.js'
import { toolOk, toolError } from '../tools/types.js'
import { McpClient } from './client.js'
import type { McpToolInfo } from './client.js'
import { loadMcpConfig } from './config.js'
import type { McpServerConfig } from './config.js'

/**
 * Manages all MCP server connections and provides a unified tool interface.
 * Integrates with the existing ToolRegistry — MCP tools appear alongside native tools.
 */
export class McpManager {
  private clients = new Map<string, McpClient>()
  private toolMap = new Map<string, { client: McpClient; tool: McpToolInfo }>()

  async loadAndConnect(): Promise<void> {
    const config = await loadMcpConfig()
    const entries = Object.entries(config.mcpServers)

    const results = await Promise.allSettled(
      entries
        .filter(([, cfg]) => cfg.enabled !== false)
        .map(([name, cfg]) => this.connectServer(name, cfg)),
    )

    for (const result of results) {
      if (result.status === 'rejected') {
        console.error('[mcp] server failed to connect:', result.reason)
      }
    }
  }

  async connectServer(name: string, config: McpServerConfig): Promise<void> {
    // Disconnect existing connection if any
    const existing = this.clients.get(name)
    if (existing) {
      await existing.disconnect()
      this.removeToolsForServer(name)
    }

    const client = new McpClient(name, config)
    await client.connect()
    this.clients.set(name, client)

    // Register discovered tools
    for (const tool of client.getTools()) {
      const qualifiedName = `mcp__${name}__${tool.name}`
      this.toolMap.set(qualifiedName, { client, tool })
    }
  }

  private removeToolsForServer(name: string): void {
    for (const [key, entry] of this.toolMap) {
      if (entry.client.serverName === name) {
        this.toolMap.delete(key)
      }
    }
  }

  /** Returns Anthropic-format tool definitions for all connected MCP tools */
  getAnthropicTools(): Anthropic.Tool[] {
    return Array.from(this.toolMap.entries()).map(([qualifiedName, { tool }]) => ({
      name: qualifiedName,
      description: `[${tool.serverName}] ${tool.description}`,
      input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
    }))
  }

  /** Check if a tool name belongs to an MCP server */
  isMcpTool(name: string): boolean {
    return this.toolMap.has(name)
  }

  /** Dispatch a tool call to the appropriate MCP server */
  async dispatch(name: string, input: Record<string, unknown>, _ctx: ToolContext): Promise<ToolResult> {
    const entry = this.toolMap.get(name)
    if (!entry) {
      return toolError(`Unknown MCP tool: ${name}`)
    }

    const result = await entry.client.callTool(entry.tool.name, input)
    return result.isError ? toolError(result.content) : toolOk(result.content)
  }

  /** MCP tools are always treated as serial (not concurrency-safe) */
  isConcurrencySafe(_name: string): boolean {
    return false
  }

  /** Get list of connected server names */
  getConnectedServers(): string[] {
    return Array.from(this.clients.entries())
      .filter(([, c]) => c.isConnected())
      .map(([name]) => name)
  }

  /** Get all tool names for a specific server */
  getServerTools(serverName: string): string[] {
    return Array.from(this.toolMap.entries())
      .filter(([, entry]) => entry.client.serverName === serverName)
      .map(([name]) => name)
  }

  /** Disconnect all servers */
  async disconnectAll(): Promise<void> {
    await Promise.allSettled(
      Array.from(this.clients.values()).map((c) => c.disconnect()),
    )
    this.clients.clear()
    this.toolMap.clear()
  }

  /** Disconnect a specific server */
  async disconnectServer(name: string): Promise<void> {
    const client = this.clients.get(name)
    if (client) {
      await client.disconnect()
      this.clients.delete(name)
      this.removeToolsForServer(name)
    }
  }
}

/** Singleton instance */
let instance: McpManager | null = null

export function getMcpManager(): McpManager {
  if (!instance) {
    instance = new McpManager()
  }
  return instance
}
