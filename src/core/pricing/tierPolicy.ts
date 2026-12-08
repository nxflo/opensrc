/**
 * tierPolicy.ts — Pure policy functions for the 4-tier pricing structure.
 *
 * This module is INTENTIONALLY pure — no DB access, no process.env reads, no
 * side effects. Callers (skill runner, budget checker, API surface) pass the
 * workspace row in and get a verdict out. Makes unit testing trivial.
 *
 * Enforcement is gated by the caller via `NXFLO_TIER_ENFORCEMENT=1` — until
 * that flag flips, these functions can be called but their verdicts are
 * advisory. Shipping flag-off first gives us a blameless observability window
 * on real skill traffic before we start issuing 429s.
 */

import type { Tier, InferenceProvider, ModelTier } from './tierTypes.js'

export type AllowDecision =
  | { allowed: true }
  | { allowed: false; code: TierDenyCode; reason: string; upgrade_hint?: string }

export type TierDenyCode =
  | 'TIER_NOT_SET'         // workspace hasn't been placed on a tier yet
  | 'MODEL_NOT_ALLOWED'    // tried Sonnet but on haiku-only tier
  | 'DAILY_CAP_EXCEEDED'   // starter hit its 50/day limit
  | 'BUDGET_BREACHED'      // monthly_budget_usd hit
  | 'PROVIDER_MISCONFIG'   // e.g. ollama-local without inference_endpoint

/**
 * Minimal workspace shape the policy needs. Subset of the full Workspace row
 * so callers can construct test fixtures without touching the DB type.
 */
export interface WorkspacePolicyView {
  token: string
  tier: Tier | null
  inferenceProvider: InferenceProvider | null
  inferenceEndpoint: string | null
  dailyInvocationCap: number | null
  modelTier: ModelTier | null
  monthlyBudgetUsd: number | null
}

/**
 * Canonical model-to-family classification. Extend as new models ship.
 * Accepts raw model names OR OpenRouter-style `anthropic/foo` ids.
 */
export function classifyModel(modelName: string): 'haiku' | 'sonnet' | 'opus' | 'other' {
  const m = modelName.toLowerCase()
  if (m.includes('haiku')) return 'haiku'
  if (m.includes('sonnet')) return 'sonnet'
  if (m.includes('opus')) return 'opus'
  return 'other'
}

/** Returns true if a workspace's model_tier allows the given model family. */
export function modelAllowedForTier(modelTier: ModelTier | null, modelName: string): boolean {
  if (modelTier === null) return true // unset = no enforcement
  if (modelTier === 'any') return true
  const family = classifyModel(modelName)
  if (modelTier === 'sonnet-allowed') return family !== 'opus'
  if (modelTier === 'haiku-only') return family === 'haiku'
  return false
}

/**
 * Check whether a skill invocation should be allowed to proceed.
 *
 * Inputs the caller must provide:
 *   - workspace — DB row
 *   - modelName — the model the caller wants to invoke
 *   - todaysInvocationCount — SELECT COUNT(*) FROM nxflo_skill_invocations WHERE workspace_id=$1 AND completed_at >= date_trunc('day', NOW())
 *   - monthlyBilledUsd — SUM(cost_usd * cost_multiplier) for the current calendar month
 *
 * Fails closed on violations; fails open (allowed) if the tier is unset or
 * the required signal isn't available.
 */
export function checkInvocation(params: {
  workspace: WorkspacePolicyView
  modelName: string
  todaysInvocationCount: number
  monthlyBilledUsd: number
}): AllowDecision {
  const { workspace: ws, modelName, todaysInvocationCount, monthlyBilledUsd } = params

  if (ws.tier === null) {
    // Fail open: workspaces that haven't been assigned a tier keep working
    // until an admin explicitly places them. This is the rollout strategy
    // — existing clients don't get 429'd overnight.
    return { allowed: true }
  }

  if (!modelAllowedForTier(ws.modelTier, modelName)) {
    return {
      allowed: false,
      code: 'MODEL_NOT_ALLOWED',
      reason: `model "${modelName}" (${classifyModel(modelName)}) not allowed on tier model_tier="${ws.modelTier}"`,
      upgrade_hint: ws.tier === 'starter'
        ? 'Upgrade to Pro BYOK ($597/mo) to use Sonnet-tier models with your own key.'
        : 'Contact admin — tier should allow this model.',
    }
  }

  if (ws.dailyInvocationCap !== null && todaysInvocationCount >= ws.dailyInvocationCap) {
    return {
      allowed: false,
      code: 'DAILY_CAP_EXCEEDED',
      reason: `daily cap of ${ws.dailyInvocationCap} invocations reached (${todaysInvocationCount} used today)`,
      upgrade_hint: ws.tier === 'starter'
        ? 'Upgrade to Pro BYOK ($597/mo) for unlimited runs with your own API key.'
        : 'Unexpected: tier is not starter but cap is set. Inspect workspace row.',
    }
  }

  if (ws.monthlyBudgetUsd !== null && monthlyBilledUsd >= ws.monthlyBudgetUsd) {
    return {
      allowed: false,
      code: 'BUDGET_BREACHED',
      reason: `monthly spend $${monthlyBilledUsd.toFixed(2)} >= budget $${ws.monthlyBudgetUsd.toFixed(2)}`,
    }
  }

  if (ws.inferenceProvider === 'ollama-local' && !ws.inferenceEndpoint) {
    return {
      allowed: false,
      code: 'PROVIDER_MISCONFIG',
      reason: 'inference_provider=ollama-local requires inference_endpoint to be set',
    }
  }

  return { allowed: true }
}

/**
 * Default knobs per tier. Applied at workspace creation / tier-placement time.
 * This table is the source of truth for the tier structure.
 */
export const TIER_DEFAULTS: Record<Tier, {
  inferenceProvider: InferenceProvider
  modelTier: ModelTier
  dailyInvocationCap: number | null
  platformFeeUsd: number
  setupFeeUsd: number
}> = {
  'starter': {
    inferenceProvider: 'vertex-managed',
    modelTier: 'haiku-only',
    dailyInvocationCap: 50,
    platformFeeUsd: 350,
    setupFeeUsd: 0,
  },
  'pro-byok': {
    inferenceProvider: 'anthropic-byok',
    modelTier: 'any',
    dailyInvocationCap: null,
    platformFeeUsd: 597,
    setupFeeUsd: 500,
  },
  'pro-concierge': {
    inferenceProvider: 'claude-max-concierge',
    modelTier: 'sonnet-allowed',
    dailyInvocationCap: null,
    platformFeeUsd: 897,
    setupFeeUsd: 500,
  },
  'scale-local': {
    inferenceProvider: 'ollama-local',
    modelTier: 'any',
    dailyInvocationCap: null,
    platformFeeUsd: 1497,
    setupFeeUsd: 2000,
  },
}

export function isTierEnforcementEnabled(): boolean {
  return process.env.NXFLO_TIER_ENFORCEMENT === '1'
}
