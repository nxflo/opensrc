/**
 * silentFallback.ts — single helper for surfacing graceful-fallback events
 *
 * Many paths in the daemon catch errors and return safe-empty values so the
 * customer prompt path never breaks (loadBriefing, loadMemoryFacts,
 * loadConnectedIntegrationsManifest, CAPI sends, etc.). Each one is defensible
 * in isolation, but compounded they create a system where silent degradation
 * is the default — exactly the failure mode that hid the dream-cycle bug for
 * five weeks.
 *
 * The fix: every silent-fallback path emits one structured log line through
 * this helper. Cloud Run auto-parses single-line JSON, so a single log-based
 * metric on `event=silent_fallback` counts every occurrence across the daemon.
 * One metric, one alert, every component instrumented.
 *
 * Contract:
 *   - This helper MUST NOT throw. Any internal failure falls back to a plain
 *     bracketed warn so the caller never has to wrap it in a try/catch.
 *   - The payload is Zod-validated before serialization so a malformed call
 *     site can't produce a metric-poisoning log line.
 *   - Severity is WARNING (console.warn). Use ERROR only for paths that
 *     should page someone; silent fallbacks are by definition non-paging.
 */
import { z } from 'zod'

const SilentFallbackPayloadSchema = z.object({
  event: z.literal('silent_fallback'),
  component: z.string().min(1),
  reason: z.string().min(1),
  context: z.record(z.string(), z.unknown()).optional(),
  timestamp: z.string(),
})

export interface LogSilentFallbackOpts {
  /** Dotted component path, e.g. `briefing.loadBriefing` or `capi.meta.send`. */
  component: string
  /** Short reason code, e.g. `today_md_missing`, `pg_query_failed`. */
  reason: string
  /** Optional structured context (workspace_id, file path, error message — no PII). */
  context?: Record<string, unknown>
}

export function logSilentFallback(opts: LogSilentFallbackOpts): void {
  try {
    const payload = SilentFallbackPayloadSchema.parse({
      event: 'silent_fallback' as const,
      component: opts.component,
      reason: opts.reason,
      context: opts.context,
      timestamp: new Date().toISOString(),
    })
    // Single-line JSON is auto-parsed by Cloud Run into structured fields,
    // enabling a log-based metric filter on jsonPayload.event="silent_fallback".
    console.warn(JSON.stringify(payload))
  } catch {
    // Helper itself must never throw. Last-resort plain message.
    console.warn(`[silent-fallback] ${opts.component}: ${opts.reason}`)
  }
}
