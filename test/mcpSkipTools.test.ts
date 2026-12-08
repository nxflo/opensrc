import { describe, expect, test } from 'bun:test'
import { MCP_SKIP_TOOLS } from '../src/apps/mcp/skipTools.js'
import { toolRequiresSuperuser } from '../src/core/auth/rbac.js'
import { toolRegistry } from '../src/core/tools/index.js'

// D1 regression: the MCP entrypoint publishes every registered tool except those
// in MCP_SKIP_TOOLS. team / consult_oracle / request_clarification used to be
// missing from that list, so they leaked onto the workspace-scoped MCP surface
// (where dispatching them only returns an inert error stub).

const registered = new Set(toolRegistry.getAll().map((t) => t.name))
const published = toolRegistry
  .getAll()
  .map((t) => t.name)
  .filter((name) => !MCP_SKIP_TOOLS.has(name))

const ORCHESTRATION_TOOLS = ['skill', 'agent', 'team', 'consult_oracle', 'request_clarification']

describe('MCP published surface excludes orchestration/meta tools', () => {
  test('the previously-leaking tools are now skipped', () => {
    expect(MCP_SKIP_TOOLS.has('team')).toBe(true)
    expect(MCP_SKIP_TOOLS.has('consult_oracle')).toBe(true)
    expect(MCP_SKIP_TOOLS.has('request_clarification')).toBe(true)
  })

  test('no registered orchestration/meta tool is published', () => {
    for (const name of ORCHESTRATION_TOOLS) {
      if (registered.has(name)) {
        expect(published).not.toContain(name)
      }
    }
  })

  test('regular marketing tools are still published', () => {
    expect(published.length).toBeGreaterThan(0)
  })
})

// The chat runner lets a superuser-only tool through for an elevated superuser
// and nobody else. An MCP session is authenticated by a workspace token and has
// no such principal, so these tools can never pass that check there.
describe('MCP published surface excludes superuser-only tools', () => {
  test('the registry holds superuser-only tools, so the next check is not empty', () => {
    expect([...registered].filter(toolRequiresSuperuser).sort()).toEqual([
      'cloud_run_list_revisions',
      'cloud_run_set_traffic',
      'cloud_sql_query',
    ])
  })

  test('no superuser-only tool is published', () => {
    expect(published.filter(toolRequiresSuperuser)).toEqual([])
  })
})
