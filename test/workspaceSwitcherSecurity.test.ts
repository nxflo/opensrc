import { describe, expect, test } from 'bun:test'
import { handleWorkspaceSwitcherRoute } from '../src/apps/daemon/routes/workspaceSwitcher.js'
import type { WorkspaceRecord } from '../src/core/auth/workspaces.js'
import type { WorkspaceUserRecord } from '../src/core/auth/seats.js'

function workspace(client: string, opts: Partial<WorkspaceRecord> = {}): WorkspaceRecord {
  return {
    token: `token-${client}`,
    client,
    displayName: client.toUpperCase(),
    createdAt: '2026-05-13T00:00:00.000Z',
    active: true,
    email: 'alice@example.com',
    role: 'owner',
    ...opts,
  }
}

function seat(client: string, opts: Partial<WorkspaceUserRecord> = {}): WorkspaceUserRecord {
  return {
    id: `seat-${client}-${opts.role ?? 'analyst'}`,
    workspaceToken: `token-${client}`,
    client,
    email: 'alice@example.com',
    role: 'analyst',
    status: 'active',
    createdAt: '2026-05-14T00:00:00.000Z',
    updatedAt: '2026-05-14T00:00:00.000Z',
    ...opts,
  }
}

function sendJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status })
}

interface RecordedIssue {
  workspace: WorkspaceRecord
  user?: WorkspaceUserRecord
}

function buildDeps(targetSeatLookup: (workspace: WorkspaceRecord, email: string) => WorkspaceUserRecord | null = () => null) {
  const issued: RecordedIssue[] = []
  const deps = {
    sendJson,
    unauthorized: () => new Response('Unauthorized', { status: 401 }),
    requireCookieCsrfIfNeeded: () => ({ ok: true as const }),
    listWorkspaces: async () => [workspace('a'), workspace('b')],
    getWorkspaceByClient: async (client: string) => (client === 'b' ? workspace('b') : null),
    issueWorkspaceSession: async (ws: WorkspaceRecord, options?: { user?: WorkspaceUserRecord }) => {
      issued.push({ workspace: ws, user: options?.user })
      return {
        accessToken: 'at',
        refreshToken: 'rt',
        accessTokenExpiresInMs: 60000,
        refreshTokenExpiresInMs: 600000,
        sessionId: 'sid',
      }
    },
    buildSessionAuthHttpResponse: (_req: Request, _session: unknown, ws: WorkspaceRecord) =>
      new Response(JSON.stringify({ ok: true, switchedTo: ws.client }), { status: 200 }),
    findActiveSeatForWorkspace: async (ws: WorkspaceRecord, email: string) => targetSeatLookup(ws, email),
    getWorkspaceAuthContext: async () => null as never, // overridden per-test below
  }
  return { deps, issued }
}

const SWITCH_REQUEST = () =>
  new Request('http://x/api/workspace/switch', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 'b' }),
  })

describe('workspace switcher — seat-aware authorization', () => {
  test('analyst seat CANNOT switch into a sibling workspace where they have no seat', async () => {
    const { deps, issued } = buildDeps(() => null) // no seat on target B
    const auth = {
      workspace: workspace('a'),
      source: 'cookie' as const,
      user: { ...seat('a', { role: 'analyst' }) },
    }
    deps.getWorkspaceAuthContext = async () => auth
    const res = await handleWorkspaceSwitcherRoute('/api/workspace/switch', SWITCH_REQUEST(), deps)
    expect(res?.status).toBe(403)
    expect(issued.length).toBe(0)
  })

  test('analyst seat CAN switch into a workspace where they have an active seat, role does NOT escalate', async () => {
    const targetSeat = seat('b', { id: 'seat-b-analyst', role: 'analyst' })
    const { deps, issued } = buildDeps(() => targetSeat)
    deps.getWorkspaceAuthContext = async () => ({
      workspace: workspace('a'),
      source: 'cookie',
      user: { ...seat('a', { role: 'analyst' }) },
    })
    const res = await handleWorkspaceSwitcherRoute('/api/workspace/switch', SWITCH_REQUEST(), deps)
    expect(res?.status).toBe(200)
    // Critical: the new session carries the target SEAT, not undefined.
    // Without this, resolvePrincipalFromSession's no-userId branch defaults
    // effectiveRole to 'owner' via normalizeWorkspaceRole.
    expect(issued.length).toBe(1)
    expect(issued[0]?.user?.id).toBe('seat-b-analyst')
    expect(issued[0]?.user?.role).toBe('analyst')
  })

  test('legacy session (no auth.user) still switches via owner-email match', async () => {
    const { deps, issued } = buildDeps(() => null)
    deps.getWorkspaceAuthContext = async () => ({
      workspace: workspace('a'),
      source: 'cookie',
      // no user — legacy single-tenant session
    })
    const res = await handleWorkspaceSwitcherRoute('/api/workspace/switch', SWITCH_REQUEST(), deps)
    expect(res?.status).toBe(200)
    expect(issued.length).toBe(1)
    // Legacy fallback issues the session with no seat — the no-userId branch
    // in resolvePrincipalFromSession then applies, preserving pre-seat behavior.
    expect(issued[0]?.user).toBeUndefined()
  })

  test('seat-based session is rejected when owner emails happen to match but no seat exists', async () => {
    // This is the core vuln: Alice owns A and B; Bob is an analyst seat on A;
    // owner email of A and B both equal 'alice@example.com'. The OLD code
    // authorized the switch purely on owner-email match and issued an
    // owner-role session for B.
    const { deps, issued } = buildDeps(() => null)
    deps.getWorkspaceAuthContext = async () => ({
      workspace: workspace('a'), // owner email = alice@example.com
      source: 'cookie',
      user: {
        ...seat('a', { role: 'analyst' }),
        email: 'bob@example.com', // Bob is a seat, not the owner
      },
    })
    const res = await handleWorkspaceSwitcherRoute('/api/workspace/switch', SWITCH_REQUEST(), deps)
    expect(res?.status).toBe(403)
    expect(issued.length).toBe(0)
  })
})
