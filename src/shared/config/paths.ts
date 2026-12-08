import { homedir } from 'os'
import { join } from 'path'

/** Canonical path resolvers for the nxflo home dir and the Obsidian vault root. */

/**
 * Every env var the resolvers below read. Any surface that propagates path config
 * into another process (the launchd plist's EnvironmentVariables block, container
 * env) must carry exactly this list — hand-maintained copies have already drifted
 * once (the plist block missed NXFLO_VAULT_DIR the day it was added here).
 */
export const PATH_ENV_VARS = ['NXFLO_HOME', 'VAULT_ROOT', 'NXFLO_VAULT_DIR'] as const

/**
 * The nxflo home/config dir. Precedence: `NXFLO_HOME` (trimmed; empty = unset)
 * → `~/.nxflo` (`/root/.nxflo`, the GCS mount, on Cloud Run).
 */
export function getNxfloHomeDir(): string {
  const override = process.env.NXFLO_HOME?.trim()
  if (override) return override
  return join(homedir(), '.nxflo')
}

/**
 * The Obsidian vault root the daemon briefing surface reads (`_daemon/Today.md`).
 * Precedence: `VAULT_ROOT` (trimmed; empty = unset) → `NXFLO_VAULT_DIR` (trimmed)
 * → `~/.nxflo/vault`. Container deployments should set `VAULT_ROOT` explicitly.
 */
let warnedVaultFallback = false

export function getVaultRoot(): string {
  const override = process.env.VAULT_ROOT?.trim()
  if (override) return override
  const vaultDir = process.env.NXFLO_VAULT_DIR?.trim()
  if (vaultDir) return vaultDir
  // In a container the home-dir fallback is usually empty, and the briefing reads
  // are fail-open — the daemon would run silently briefing-less. Say it out loud, once.
  if (!warnedVaultFallback && process.env.NODE_ENV === 'production') {
    warnedVaultFallback = true
    console.warn('[paths] VAULT_ROOT/NXFLO_VAULT_DIR are unset — falling back to ~/.nxflo/vault. In production this vault is likely empty; set VAULT_ROOT explicitly.')
  }
  return join(homedir(), '.nxflo', 'vault')
}
