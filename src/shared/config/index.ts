import { join } from 'path'
import { mkdir, readFile, writeFile, chmod } from 'fs/promises'
import { existsSync } from 'fs'
import { timingSafeEqual } from 'crypto'
import { getNxfloHomeDir } from './paths.js'

const configDir = () => getNxfloHomeDir()
const configPath = () => join(configDir(), 'config.json')

interface NxfloConfig {
  anthropicApiKey?: string
  adminToken?: string
}

async function readConfig(): Promise<NxfloConfig> {
  try {
    const path = configPath()
    // One-time migration: lock down permissions if file exists
    if (existsSync(path)) {
      await chmod(path, 0o600)
    }
    const raw = await readFile(path, 'utf-8')
    return JSON.parse(raw) as NxfloConfig
  } catch {
    return {}
  }
}

async function writeConfig(config: NxfloConfig): Promise<void> {
  await mkdir(configDir(), { recursive: true })
  await writeFile(configPath(), JSON.stringify(config, null, 2), { encoding: 'utf-8', mode: 0o600 })
}

export async function saveApiKey(key: string): Promise<void> {
  const config = await readConfig()
  config.anthropicApiKey = key
  await writeConfig(config)
}

export async function getApiKey(): Promise<string | undefined> {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY
  const config = await readConfig()
  return config.anthropicApiKey
}

export async function getStoredApiKey(): Promise<string | undefined> {
  const config = await readConfig()
  return config.anthropicApiKey
}

export async function getAdminToken(): Promise<string | undefined> {
  if (process.env.NXFLO_ADMIN_TOKEN) return process.env.NXFLO_ADMIN_TOKEN
  const config = await readConfig()
  return config.adminToken
}

export async function setAdminToken(token: string): Promise<void> {
  const config = await readConfig()
  config.adminToken = token
  await writeConfig(config)
}

export async function validateAdminToken(provided: string): Promise<boolean> {
  const stored = await getAdminToken()
  if (!stored) return false
  // Constant-time comparison to prevent timing attacks
  if (provided.length !== stored.length) return false
  return timingSafeEqual(Buffer.from(provided), Buffer.from(stored))
}
