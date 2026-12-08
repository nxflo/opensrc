/**
 * Zapier lead alert dispatch.
 *
 * Fire-and-forget POST to a Zapier Catch Hook URL on every CRM lead created
 * for the configured workspace. The Zap downstream fans out to SMS, Slack,
 * push, whatever — owned by the workspace operator in their Zapier account,
 * not by us.
 *
 * Configuration:
 *
 * - `NXFLO_ZAPIER_LEAD_WEBHOOK_URL` — the catch-hook URL. If unset, this
 *   integration is a no-op and no requests fire.
 * - `NXFLO_ZAPIER_LEAD_WORKSPACE` — restrict dispatch to a specific workspace
 *   client (default: `nxflo`). Set to `*` to fire for every workspace, or
 *   leave default while only the nxflo workspace is wired. Other workspaces
 *   bring their own Zapier account.
 *
 * Per-workspace URL configuration belongs in `nxflo_integration_tokens.config`
 * once we support more than one tenant on this code path. For now the env-var
 * gate is the smallest correct surface.
 */

import { getPublicUrl } from '../../shared/config/deployment.js'

const PAYLOAD_VERSION = '2026-05-19'

interface LeadAlertInput {
  workspace: string
  leadId: string
  contactName: string | null
  email: string | null
  phone: string | null
  company: string | null
  role?: string | null
  spend?: string | null
  message: string | null
  landingPage: string | null
  referer: string | null
  utm?: Record<string, string | null | undefined> | null
  createdAt: string
}

function readWebhookUrl(): string | null {
  const value = (process.env.NXFLO_ZAPIER_LEAD_WEBHOOK_URL ?? '').trim()
  if (!value) return null
  // Defense in depth: only allow Zapier's catch-hook host. Anything else
  // configured here is a deploy mistake, not a feature.
  try {
    const host = new URL(value).host
    if (host !== 'hooks.zapier.com') return null
  } catch {
    return null
  }
  return value
}

function readAllowedWorkspace(): string {
  const value = (process.env.NXFLO_ZAPIER_LEAD_WORKSPACE ?? '').trim()
  return value || 'nxflo'
}

function isAllowed(workspace: string): boolean {
  const allowed = readAllowedWorkspace()
  if (allowed === '*') return true
  return workspace === allowed
}

function buildDeepLink(workspace: string, leadId: string): string {
  // Best-effort deep link into the data surface. The full path resolves in
  // the SPA — this is just the hint Zapier renders as a tap target.
  return `${getPublicUrl()}/data?workspace=${encodeURIComponent(workspace)}&lead=${encodeURIComponent(leadId)}`
}

function buildPayload(input: LeadAlertInput): Record<string, unknown> {
  return {
    event: 'lead.created',
    workspace: input.workspace,
    payload_version: PAYLOAD_VERSION,
    lead: {
      id: input.leadId,
      name: input.contactName ?? '',
      email: input.email ?? '',
      phone: input.phone ?? '',
      company: input.company ?? '',
      role: input.role ?? '',
      spend: input.spend ?? '',
      message: input.message ?? '',
      landing_page: input.landingPage ?? '',
      referer: input.referer ?? '',
      utm_source: input.utm?.utm_source ?? '',
      utm_medium: input.utm?.utm_medium ?? '',
      utm_campaign: input.utm?.utm_campaign ?? '',
      utm_content: input.utm?.utm_content ?? '',
      utm_term: input.utm?.utm_term ?? '',
      created_at: input.createdAt,
    },
    deep_link: buildDeepLink(input.workspace, input.leadId),
  }
}

export function isZapierLeadAlertEnabled(): boolean {
  return Boolean(readWebhookUrl())
}

export async function sendZapierLeadAlert(input: LeadAlertInput): Promise<void> {
  const url = readWebhookUrl()
  if (!url) return
  if (!isAllowed(input.workspace)) return

  const body = buildPayload(input)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) {
      console.warn('zapier_lead_alert.dispatch_failed', {
        workspace: input.workspace,
        leadId: input.leadId,
        status: res.status,
      })
    }
  } catch (err) {
    // Never let an alert failure interrupt the lead-intake response.
    console.warn('zapier_lead_alert.dispatch_threw', {
      workspace: input.workspace,
      leadId: input.leadId,
      error: err instanceof Error ? err.message : String(err),
    })
  }
}
