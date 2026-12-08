/**
 * Factory for generating ad platform route handlers.
 * Each platform gets: status, connect, callback, disconnect
 */

export interface AdPlatformRouteDef {
  slug: string           // URL slug: "tiktok", "pinterest", etc.
  label: string          // Display label: "TikTok Ads", "Pinterest Ads", etc.
  getAuthUrl: (state: string, redirectUri: string) => string
  getRedirectUri: (publicUrl: string) => string
  exchangeCode: (client: string, code: string, redirectUri: string) => Promise<unknown>
  getStatus: (client: string) => Promise<{ connected: boolean }>
  disconnect: (client: string) => Promise<boolean>
  stateFlow: string
  /** TikTok uses 'auth_code' instead of 'code' in callback */
  codeParam?: string
}

type AdPlatformAuditAction = 'connect.initiated' | 'connect.succeeded' | 'connect.failed' | 'disconnect'

interface AdPlatformAuditInput {
  client: string
  action: AdPlatformAuditAction
  actor: string
  payload?: Record<string, unknown>
}

export function getAdPlatformRoutePatterns(def: AdPlatformRouteDef): Record<string, string[]> {
  const base = `/api/integrations/${def.slug}`
  return {
    [`${base}/status`]: ['GET'],
    [`${base}/connect`]: ['GET'],
    [`${base}/callback`]: ['GET'],
    [`${base}/disconnect`]: ['POST'],
  }
}

/**
 * Returns a handler function that can be called from the main route dispatcher.
 * Returns null if the pathname doesn't match this platform.
 */
export function handleAdPlatformRoute(
  def: AdPlatformRouteDef,
  pathname: string,
  method: string,
  ctx: {
    getAuth: () => Promise<{ workspace: { client: string } } | null>
    getUrlParam: (name: string) => string | null
    issueState: (client: string, returnTo: string, apps: string[], flow: string) => string
    consumeState: (state: string, flow: string) => { client: string; returnTo?: string } | null
    requireCsrf: (auth: never, source: string) => { ok: boolean; error?: string; status?: number }
    getAuthSource: () => string
    json: (data: unknown, status?: number) => Response
    redirect: (url: string) => Response
    serveHtml: (html: string) => Response
    escapeHtml: (s: string) => string
    buildDefaultReturnUrl: () => string
    normalizeReturnUrl: (url: string | null, fallback: string) => string
    withRedirectParams: (url: string, params: Record<string, string>) => string
    publicUrl: string
    audit?: (event: AdPlatformAuditInput) => void
  },
): Promise<Response> | null {
  const base = `/api/integrations/${def.slug}`
  const codeParam = def.codeParam ?? 'code'

  // Status
  if (pathname === `${base}/status` && method === 'GET') {
    return (async () => {
      const auth = await ctx.getAuth()
      if (!auth) return ctx.json({ error: 'Unauthorized' }, 401)
      try {
        const status = await def.getStatus(auth.workspace.client)
        return ctx.json(status)
      } catch (err) {
        return ctx.json({ error: err instanceof Error ? err.message : `Failed to load ${def.label} status.` }, 500)
      }
    })()
  }

  // Connect (redirect to OAuth)
  if (pathname === `${base}/connect` && method === 'GET') {
    return (async () => {
      const auth = await ctx.getAuth()
      if (!auth) return ctx.json({ error: 'Unauthorized' }, 401)
      const returnTo = ctx.normalizeReturnUrl(ctx.getUrlParam('returnTo'), ctx.buildDefaultReturnUrl())
      try {
        const state = ctx.issueState(auth.workspace.client, returnTo, [def.slug], def.stateFlow)
        const redirectUri = def.getRedirectUri(ctx.publicUrl)
        const authUrl = def.getAuthUrl(state, redirectUri)
        ctx.audit?.({
          client: auth.workspace.client,
          action: 'connect.initiated',
          actor: 'workspace_user',
          payload: { platform: def.slug, label: def.label },
        })
        return ctx.redirect(authUrl)
      } catch (err) {
        const message = err instanceof Error ? err.message : `Failed to initialize ${def.label} OAuth.`
        ctx.audit?.({
          client: auth.workspace.client,
          action: 'connect.failed',
          actor: 'workspace_user',
          payload: { platform: def.slug, label: def.label, reason: message },
        })
        return ctx.redirect(ctx.withRedirectParams(returnTo, { [def.slug]: 'error', [`${def.slug}_message`]: message }))
      }
    })()
  }

  // Callback
  if (pathname === `${base}/callback` && method === 'GET') {
    return (async () => {
      const state = ctx.getUrlParam('state') ?? ''
      const stateMeta = ctx.consumeState(state, def.stateFlow)
      const code = ctx.getUrlParam(codeParam) ?? ''
      const error = ctx.getUrlParam('error_description') ?? ctx.getUrlParam('error')
      const returnTo = stateMeta?.returnTo
        ? ctx.normalizeReturnUrl(stateMeta.returnTo, ctx.buildDefaultReturnUrl())
        : undefined

      if (error) {
        if (stateMeta?.client) {
          ctx.audit?.({
            client: stateMeta.client,
            action: 'connect.failed',
            actor: 'oauth_callback',
            payload: { platform: def.slug, label: def.label, reason: error },
          })
        }
        if (returnTo) {
          return ctx.redirect(ctx.withRedirectParams(returnTo, { [def.slug]: 'error', [`${def.slug}_message`]: error }))
        }
        return ctx.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${def.label}</title></head><body><h2>${def.label} Connection Failed</h2><p>${ctx.escapeHtml(error)}</p><p>Close this tab and try again.</p></body></html>`)
      }

      if (!stateMeta || !code) {
        return ctx.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${def.label}</title></head><body><h2>Invalid or expired OAuth state</h2><p>Close this tab and reconnect from nxflo.</p></body></html>`)
      }

      try {
        const redirectUri = def.getRedirectUri(ctx.publicUrl)
        await def.exchangeCode(stateMeta.client, code, redirectUri)
        ctx.audit?.({
          client: stateMeta.client,
          action: 'connect.succeeded',
          actor: 'oauth_callback',
          payload: { platform: def.slug, label: def.label },
        })
        if (returnTo) {
          return ctx.redirect(ctx.withRedirectParams(returnTo, { [def.slug]: 'connected' }))
        }
        return ctx.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${def.label}</title></head><body><h2>${def.label} Connected</h2><p>You can close this tab and return to nxflo.</p></body></html>`)
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Unknown error'
        ctx.audit?.({
          client: stateMeta.client,
          action: 'connect.failed',
          actor: 'oauth_callback',
          payload: { platform: def.slug, label: def.label, reason: message },
        })
        if (returnTo) {
          return ctx.redirect(ctx.withRedirectParams(returnTo, { [def.slug]: 'error', [`${def.slug}_message`]: message }))
        }
        return ctx.serveHtml(`<!doctype html><html><head><meta charset="utf-8"><title>${def.label}</title></head><body><h2>${def.label} Connection Failed</h2><p>${ctx.escapeHtml(message)}</p><p>Close this tab and try again.</p></body></html>`)
      }
    })()
  }

  // Disconnect
  if (pathname === `${base}/disconnect` && method === 'POST') {
    return (async () => {
      const auth = await ctx.getAuth()
      if (!auth) return ctx.json({ error: 'Unauthorized' }, 401)
      const csrf = ctx.requireCsrf(auth as never, ctx.getAuthSource())
      if (!csrf.ok) return ctx.json({ error: csrf.error }, csrf.status ?? 403)
      const ok = await def.disconnect(auth.workspace.client)
      ctx.audit?.({
        client: auth.workspace.client,
        action: 'disconnect',
        actor: 'workspace_user',
        payload: { platform: def.slug, label: def.label, ok },
      })
      return ctx.json({ ok })
    })()
  }

  return null
}
