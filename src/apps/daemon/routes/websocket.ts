import { consumeWorkspaceWsTicketContext } from '../../../core/auth/sessionTokens.js'
import type { WorkspaceRecord } from '../../../core/auth/workspaces.js'

export interface WebSocketUpgradeData {
  workspace: WorkspaceRecord
  sessionId: string
  workspaceSessionVersion: number
}

interface WebSocketUpgradeDeps {
  unauthorized: () => Response
  upgrade: (data: WebSocketUpgradeData) => boolean
}

export async function handleWebSocketUpgradeRoute(
  pathname: string,
  url: URL,
  deps: WebSocketUpgradeDeps,
): Promise<Response | undefined | null> {
  if (pathname !== '/ws') return null
  const ticket = url.searchParams.get('ticket')?.trim() ?? ''
  if (!ticket) return deps.unauthorized()
  const context = await consumeWorkspaceWsTicketContext(ticket)
  if (!context) return deps.unauthorized()
  const ok = deps.upgrade({
    workspace: context.workspace,
    sessionId: context.sessionId,
    workspaceSessionVersion: context.workspaceSessionVersion,
  })
  if (ok) return undefined
  return new Response('WebSocket upgrade failed', { status: 426 })
}
