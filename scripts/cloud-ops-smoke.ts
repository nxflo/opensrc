// End-to-end smoke for D-C cloud ops tools.
// Run with: bun run /tmp/cloud-ops-smoke.ts
import { toolRegistry } from '../src/core/tools/index.js'
import { permissionRequiredForTool, toolRequiresSuperuser, hasWorkspacePermission, principalIsElevatedSuperuser } from '../src/core/auth/rbac.js'

const SMOKE = '__cloud_ops_smoke__'
const out: string[] = []
let passed = 0
let failed = 0

function check(label: string, cond: boolean, detail?: string): void {
  if (cond) {
    out.push(`  ✓ ${label}`)
    passed++
  } else {
    out.push(`  ✗ ${label}${detail ? ` — ${detail}` : ''}`)
    failed++
  }
}

out.push('## Layer 1 — tool registration')
check('cloud_run_list_revisions registered', !!toolRegistry.get('cloud_run_list_revisions'))
check('cloud_run_set_traffic registered', !!toolRegistry.get('cloud_run_set_traffic'))
check('cloud_sql_query registered', !!toolRegistry.get('cloud_sql_query'))

out.push('\n## Layer 2 — RBAC registry')
check('cloud_run_list_revisions requires superuser', toolRequiresSuperuser('cloud_run_list_revisions'))
check('cloud_run_set_traffic requires superuser', toolRequiresSuperuser('cloud_run_set_traffic'))
check('cloud_sql_query requires superuser', toolRequiresSuperuser('cloud_sql_query'))
check('cloud_run_set_traffic permission = data_write', permissionRequiredForTool('cloud_run_set_traffic') === 'data_write')
check('cloud_run_list_revisions permission = null (read)', permissionRequiredForTool('cloud_run_list_revisions') === null)
check('ground_claim permission = null (unmapped)', permissionRequiredForTool('ground_claim') === null)
check('crm_save_contact permission = data_write', permissionRequiredForTool('crm_save_contact') === 'data_write')

out.push('\n## Layer 3 — principal logic')
const ownerCustomer = { role: 'owner', isSuperuser: false }
const ownerOperator = { role: 'owner', isSuperuser: true }
const analyst = { role: 'analyst', isSuperuser: false }
const billingOnly = { role: 'billing-only', isSuperuser: false }

check('customer owner is NOT elevated', !principalIsElevatedSuperuser(ownerCustomer))
check('operator owner IS elevated', principalIsElevatedSuperuser(ownerOperator))
check('owner customer has data_write', hasWorkspacePermission(ownerCustomer, 'data_write'))
check('analyst customer lacks data_write', !hasWorkspacePermission(analyst, 'data_write'))
check('billing-only lacks data_write', !hasWorkspacePermission(billingOnly, 'data_write'))

out.push('\n## Layer 4 — schema validation')
const r1 = await toolRegistry.dispatch('cloud_run_set_traffic', {}, { client: SMOKE })
check(
  'set_traffic rejects missing fields with structured error',
  !r1.ok && r1.content.includes('Invalid input') && r1.content.includes('revision'),
)
const r2 = await toolRegistry.dispatch('cloud_sql_query', { query: 'not_a_real_template' }, { client: SMOKE })
check(
  'cloud_sql_query rejects unknown template enum value',
  !r2.ok && r2.content.includes('Invalid option'),
)

out.push('\n## Layer 5 — graceful failure (no metadata server locally)')
const listResult = await toolRegistry.dispatch('cloud_run_list_revisions', {}, { client: SMOKE })
check(
  'list_revisions returns graceful error when no metadata token',
  listResult.content.includes('metadata-server'),
  `got: ${listResult.content.slice(0, 100)}`,
)
check('list_revisions marks result as error', !listResult.ok)

out.push('\n## Layer 6 — cloud_sql_query enum templates')
const sqlTool = toolRegistry.get('cloud_sql_query')!
const anthropicTool = sqlTool.toAnthropicTool()
const enumKeys = (anthropicTool.input_schema as any)?.properties?.query?.enum ?? []
check('cloud_sql_query exposes 5 templates', enumKeys.length === 5)
const expectedTemplates = ['recent_lead_count', 'workspaces_summary', 'workflow_runs_24h', 'capi_events_24h', 'auth_sessions_active']
for (const t of expectedTemplates) {
  check(`template "${t}" in enum`, enumKeys.includes(t))
}

out.push('')
out.push(`## Summary: ${passed} passed, ${failed} failed`)
console.log(out.join('\n'))
process.exit(failed > 0 ? 1 : 0)
