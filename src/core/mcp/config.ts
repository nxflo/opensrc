import { existsSync } from 'node:fs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'

export interface McpServerConfig {
  /** Transport type. Default: "stdio" */
  type?: 'stdio' | 'http' | 'sse'
  /** Command to spawn (stdio only) */
  command?: string
  /** Arguments for the command */
  args?: string[]
  /** Environment variables passed to the subprocess */
  env?: Record<string, string>
  /** URL for http/sse transports */
  url?: string
  /** HTTP headers for http/sse transports */
  headers?: Record<string, string>
  /** Whether this server is enabled (default: true) */
  enabled?: boolean
}

export interface McpConfig {
  mcpServers: Record<string, McpServerConfig>
}

const configDir = () => getNxfloHomeDir()
const configPath = () => join(configDir(), 'mcp.json')

const EMPTY_CONFIG: McpConfig = { mcpServers: {} }

/** Built-in MCP servers that auto-enable when their env vars are present */
function getBuiltinServers(): Record<string, McpServerConfig> {
  const builtins: Record<string, McpServerConfig> = {}

  // Synter — 14 ad platforms (Google, Meta, TikTok, LinkedIn, Reddit, Pinterest, Snapchat, Microsoft, etc.)
  if (process.env.SYNTER_API_KEY) {
    builtins.synter = {
      command: 'npx',
      args: ['-y', '@iflow-mcp/jshorwitz-synter-mcp-server'],
      env: { SYNTER_API_KEY: process.env.SYNTER_API_KEY },
    }
  }

  return builtins
}

export async function loadMcpConfig(): Promise<McpConfig> {
  const builtins = getBuiltinServers()

  let userConfig: McpConfig = EMPTY_CONFIG
  const path = configPath()
  if (existsSync(path)) {
    try {
      const raw = await readFile(path, 'utf-8')
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && parsed.mcpServers) {
        userConfig = parsed as McpConfig
      }
    } catch {
      // ignore malformed config
    }
  }

  // User config overrides builtins
  return {
    mcpServers: { ...builtins, ...userConfig.mcpServers },
  }
}

export async function saveMcpConfig(config: McpConfig): Promise<void> {
  await mkdir(configDir(), { recursive: true })
  await writeFile(configPath(), JSON.stringify(config, null, 2), { mode: 0o600 })
}

export function getMcpConfigPath(): string {
  return configPath()
}
