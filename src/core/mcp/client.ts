import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js'
import type { McpServerConfig } from './config.js'

export interface McpToolInfo {
  name: string
  description: string
  inputSchema: Record<string, unknown>
  serverName: string
}

export interface McpToolCallResult {
  content: string
  isError: boolean
}

const CONNECT_TIMEOUT_MS = 15_000
const CALL_TIMEOUT_MS = 60_000

export class McpClient {
  readonly serverName: string
  private client: Client | null = null
  private transport: Transport | null = null
  private tools: McpToolInfo[] = []
  private connected = false

  constructor(
    serverName: string,
    private readonly config: McpServerConfig,
  ) {
    this.serverName = serverName
  }

  async connect(): Promise<void> {
    if (this.connected) return

    const transport = this.createTransport()
    this.transport = transport

    const client = new Client({
      name: 'nxflo',
      version: '1.0.0',
    })

    const timeout = AbortSignal.timeout(CONNECT_TIMEOUT_MS)
    await client.connect(transport, { signal: timeout } as never)
    this.client = client
    this.connected = true

    await this.discoverTools()
  }

  private createTransport(): Transport {
    const type = this.config.type ?? 'stdio'

    if (type === 'stdio') {
      if (!this.config.command) {
        throw new Error(`MCP server "${this.serverName}": stdio transport requires "command"`)
      }
      return new StdioClientTransport({
        command: this.config.command,
        args: this.config.args ?? [],
        env: { ...process.env, ...(this.config.env ?? {}) } as Record<string, string>,
      })
    }

    if (type === 'sse') {
      if (!this.config.url) {
        throw new Error(`MCP server "${this.serverName}": sse transport requires "url"`)
      }
      return new SSEClientTransport(new URL(this.config.url), {
        requestInit: this.config.headers
          ? { headers: this.config.headers }
          : undefined,
      })
    }

    if (type === 'http') {
      if (!this.config.url) {
        throw new Error(`MCP server "${this.serverName}": http transport requires "url"`)
      }
      return new StreamableHTTPClientTransport(new URL(this.config.url), {
        requestInit: this.config.headers
          ? { headers: this.config.headers }
          : undefined,
      })
    }

    throw new Error(`MCP server "${this.serverName}": unsupported transport type "${type}"`)
  }

  private async discoverTools(): Promise<void> {
    if (!this.client) return
    try {
      const result = await this.client.listTools()
      this.tools = result.tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema: (t.inputSchema ?? { type: 'object', properties: {} }) as Record<string, unknown>,
        serverName: this.serverName,
      }))
    } catch {
      this.tools = []
    }
  }

  getTools(): McpToolInfo[] {
    return this.tools
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<McpToolCallResult> {
    if (!this.client || !this.connected) {
      return { content: `MCP server "${this.serverName}" is not connected`, isError: true }
    }

    try {
      const result = await this.client.callTool(
        { name, arguments: args },
        undefined,
        { timeout: CALL_TIMEOUT_MS },
      )

      const text = (result.content as Array<{ type: string; text?: string }>)
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text ?? '')
        .join('\n') ?? ''

      return { content: text || 'Done.', isError: result.isError === true }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return { content: `MCP tool "${name}" failed: ${msg}`, isError: true }
    }
  }

  async disconnect(): Promise<void> {
    this.connected = false
    this.tools = []
    try {
      await this.transport?.close()
    } catch {
      // ignore cleanup errors
    }
    this.client = null
    this.transport = null
  }

  isConnected(): boolean {
    return this.connected
  }
}
