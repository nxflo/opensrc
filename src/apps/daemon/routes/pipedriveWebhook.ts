import {
  loadPipedriveConfig,
  parsePipedriveWebhook,
  verifyPipedriveSignature,
  normalizeLead,
  fanOutLead,
} from '../../../core/integrations/pipedrive.js'
import {
  leadDispositionFromPipedrive,
  sanitizeLeadDispositionInput,
  upsertCrmFromLeadDisposition,
  upsertSanitizedLeadDisposition,
} from '../../../core/storage/postgresStorage.js'

const ROUTE_PREFIX = '/api/webhooks/pipedrive/'

type LogLevel = 'info' | 'warn' | 'error'

export interface PipedriveWebhookDeps {
  sendJson: (data: unknown, status?: number) => Response
  logEvent: (level: LogLevel, event: string, details?: Record<string, unknown>) => void
  /**
   * Fire any workflows registered against a Pipedrive event-shaped webhookId
   * (`pipedrive:<entity>.<action>:<client>`). Workflows are read-only by
   * policy when triggered from a non-manual source — the runner blocks
   * external_write nodes for webhook triggers (workflows/policy.ts:130).
   *
   * Optional so existing test scaffolds can omit it without crashing.
   */
  dispatchWebhookWorkflows?: (webhookId: string, client: string, payload: Record<string, unknown>) => void
}

/**
 * Stable webhookId convention for Pipedrive events. Seed a workflow against
 * this id (e.g. `pipedrive:lead.create:nxflo`) to make it fire on every
 * matching event.
 */
export function pipedriveEventWebhookId(entity: string, action: string, client: string): string {
  return `pipedrive:${entity}.${action}:${client}`
}

function timingSafeBasicAuthOk(header: string | null, expected: string): boolean {
  if (!header || !header.startsWith('Basic ')) return false
  const got = header.slice(6).trim()
  // Constant-time compare via length + char xor; small headers, no need for crypto.timingSafeEqual.
  if (got.length !== expected.length) return false
  let diff = 0
  for (let i = 0; i < got.length; i++) diff |= got.charCodeAt(i) ^ expected.charCodeAt(i)
  return diff === 0
}

export async function handlePipedriveWebhookRoute(
  pathname: string,
  req: Request,
  deps: PipedriveWebhookDeps,
): Promise<Response | null> {
  if (!pathname.startsWith(ROUTE_PREFIX)) return null
  if (req.method !== 'POST') return deps.sendJson({ error: 'Method not allowed' }, 405)

  const client = decodeURIComponent(pathname.slice(ROUTE_PREFIX.length)).trim()
  if (!client || client.includes('/')) {
    return deps.sendJson({ error: 'Bad client in webhook path' }, 400)
  }

  const config = await loadPipedriveConfig(client)
  if (!config) {
    deps.logEvent('warn', 'pipedrive_webhook_no_config', { client })
    return deps.sendJson({ error: 'Pipedrive not configured for client' }, 404)
  }

  // Read raw body once — needed for both signature verification and parse.
  const rawBody = await req.text()

  // Auth: prefer HMAC if a signing secret is configured; fall back to basic auth
  // (Pipedrive sends the basic-auth credentials set when registering the webhook).
  const signature = req.headers.get('x-pipedrive-signature')
  const authHeader = req.headers.get('authorization')

  let authed = false
  if (config.webhookSecret && signature) {
    authed = verifyPipedriveSignature(rawBody, signature, config.webhookSecret)
    if (!authed) {
      deps.logEvent('warn', 'pipedrive_webhook_bad_signature', { client })
      return deps.sendJson({ error: 'Invalid signature' }, 401)
    }
  } else if (config.webhookSecret && !signature) {
    // If we expect HMAC but didn't get one, fall through to basic-auth so
    // a webhook registered with credentials still works during transition.
    if (config.apiToken && authHeader) {
      authed = timingSafeBasicAuthOk(authHeader, Buffer.from(`pipedrive:${config.apiToken}`).toString('base64'))
    }
  } else if (authHeader && config.apiToken) {
    authed = timingSafeBasicAuthOk(authHeader, Buffer.from(`pipedrive:${config.apiToken}`).toString('base64'))
  }

  if (!authed) {
    deps.logEvent('warn', 'pipedrive_webhook_unauth', { client })
    return deps.sendJson({ error: 'Unauthorized' }, 401)
  }

  const parsed = parsePipedriveWebhook(rawBody)
  if (!parsed) {
    deps.logEvent('warn', 'pipedrive_webhook_invalid_payload', { client, bodyPreview: rawBody.slice(0, 200) })
    return deps.sendJson({ error: 'Invalid Pipedrive payload' }, 400)
  }

  deps.logEvent('info', 'pipedrive_webhook_received', {
    client,
    entity: parsed.meta.entity,
    action: parsed.meta.action,
    id: parsed.meta.id,
  })

  // Only fan out for create/change of lead/deal — ignore delete/merge/etc.
  const { entity, action } = parsed.meta
  const interesting =
    (entity === 'lead' && (action === 'create' || action === 'change')) ||
    (entity === 'deal' && (action === 'create' || action === 'change'))

  if (!interesting) {
    return deps.sendJson({ ok: true, ignored: `${entity}.${action}` })
  }

  try {
    const lead = normalizeLead(parsed.data, config.fieldMap)
    const dispositionInput = sanitizeLeadDispositionInput(leadDispositionFromPipedrive(client, parsed.meta, lead))
    const disposition = await upsertSanitizedLeadDisposition(dispositionInput)
    if (disposition) {
      await upsertCrmFromLeadDisposition(disposition).catch(err => {
        deps.logEvent('warn', 'pipedrive_crm_mirror_failed', {
          client,
          dispositionId: disposition.id,
          error: err instanceof Error ? err.message : String(err),
        })
      })
    }
    const result = await fanOutLead(client, parsed.meta, lead, {
      eventSourceUrl: config.eventSourceUrl,
    })

    deps.logEvent('info', 'pipedrive_fanout_complete', {
      client,
      leadId: lead.leadId,
      dispositionId: disposition?.id,
      meta: 'success' in result.meta ? result.meta.success : false,
      metaError: 'error' in result.meta ? result.meta.error : undefined,
      ga4: 'success' in result.ga4 ? result.ga4.success : false,
      ga4Error: 'error' in result.ga4 ? result.ga4.error : undefined,
    })

    // Dispatch any workflows seeded against this Pipedrive event. Fire-and-forget;
    // the workflow runner enforces policy (external_write blocked on webhook
    // triggers) and budget caps on each agent_call node.
    if (deps.dispatchWebhookWorkflows) {
      const webhookId = pipedriveEventWebhookId(entity, action, client)
      const payload: Record<string, unknown> = {
        entity,
        action,
        client,
        lead,
        meta: parsed.meta,
        dispositionId: disposition?.id,
      }
      deps.dispatchWebhookWorkflows(webhookId, client, payload)
    }

    return deps.sendJson({ ok: true, leadId: lead.leadId, disposition, fanout: result })
  } catch (err) {
    deps.logEvent('error', 'pipedrive_fanout_error', {
      client,
      entity,
      action,
      error: err instanceof Error ? err.message : String(err),
    })
    return deps.sendJson({ error: 'Fan-out failed' }, 500)
  }
}
