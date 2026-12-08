/**
 * Pricing tier unions.
 *
 * These previously lived in `storage/postgres/schema/workspaces.ts` alongside a
 * Drizzle table definition that the runtime never used (connection.ts is raw
 * SQL). They are consumed type-only by `pricing/tierPolicy.ts`, so they belong
 * in the pricing domain — moving them here lets the dead Drizzle schema dir +
 * the drizzle-orm/drizzle-kit deps be removed.
 *
 * Note: `Tier` here is the billing/plan tier and is unrelated to the UI `Tier`
 * in `shared/branding/tiers.ts` (a name collision — do not merge them).
 */

export type Tier = 'starter' | 'pro-byok' | 'pro-concierge' | 'scale-local'
export type InferenceProvider =
  | 'vertex-managed'
  | 'anthropic-byok'
  | 'openai-byok'
  | 'claude-max-concierge'
  | 'ollama-local'
export type ModelTier = 'haiku-only' | 'sonnet-allowed' | 'any'
