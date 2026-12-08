/**
 * Tools that must NOT be published on the workspace-scoped MCP surface.
 *
 * - Orchestration / meta tools (skill, agent, team, consult_oracle,
 *   request_clarification) require the full agent runner. Dispatched directly
 *   over MCP they only return inert error stubs, so exposing them is a pure
 *   surface-area leak — keep them off the published tool list. The names are
 *   derived from SKILL_TOOL_ORCHESTRATION_NAMES in core/tools/skillToolGrants.ts
 *   (the same set skill `tools:` grants are filtered against) so the two lists
 *   cannot drift.
 *
 * - Superuser-only tools (SUPERUSER_ONLY_TOOLS in core/auth/rbac.ts) reach the
 *   host's own infrastructure and report across workspaces. The chat runner
 *   lets them through for an elevated superuser and nobody else. An MCP session
 *   is authenticated by a workspace token and carries no such principal, so
 *   here they are never published.
 *
 * Pure data module (no side effects beyond the import) so the MCP entrypoint and
 * tests can both import it.
 */
import { SUPERUSER_ONLY_TOOLS } from '../../core/auth/rbac.js'
import { SKILL_TOOL_ORCHESTRATION_NAMES } from '../../core/tools/skillToolGrants.js'

export const MCP_SKIP_TOOLS: ReadonlySet<string> = new Set([
  // orchestration / meta — agent runner only
  ...SKILL_TOOL_ORCHESTRATION_NAMES,
  // superuser-only — no workspace token is an elevated superuser
  ...SUPERUSER_ONLY_TOOLS,
])
