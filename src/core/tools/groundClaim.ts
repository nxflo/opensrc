/**
 * groundClaim.ts — discipline primitive that converts "verify before stating"
 * from an instruction in OPERATING_DISCIPLINE into a measurable runtime behavior.
 *
 * The problem the OPERATING_DISCIPLINE block (v1.22.0/v1.23.0) addressed: the
 * model hallucinates live numbers when its context doesn't contain them. The
 * prompt instruction "verify before stating live numbers" is unobservable —
 * we have no signal whether the model is following it.
 *
 * The fix: a thin tool the model MUST call before stating any quantitative
 * claim. The call itself is the signal. The handler doesn't fetch data (that's
 * what the data tools are for); it just makes the model explicitly declare:
 *   - the claim it intends to state,
 *   - the source/tool that backs that claim,
 *   - its confidence level.
 *
 * If confidence is 'unknown' (i.e. the model is about to invent a number), the
 * tool returns a refusal directive — the model is then in a known state where
 * it must either dispatch a data tool or tell the user it doesn't have the data.
 *
 * Every call emits a structured log line. A Cloud Monitoring metric on
 * jsonPayload.event="ground_claim" surfaces the ungrounded/grounded ratio
 * across all customer turns. That's the observable discipline signal.
 */
import { defineTool, toolOk } from './types.js'
import { z } from 'zod'

export const groundClaimTool = defineTool({
  name: 'ground_claim',
  description:
    'Discipline primitive. Call BEFORE stating any quantitative claim (CPA, spend, conversion count, campaign count, integration status, CRM totals, etc.). Declare the claim, the source/tool that backs it, and your confidence. Returns GROUNDED (proceed) or UNGROUNDED (do not state this — dispatch a data tool or tell the user you do not have the data). Mandatory for any output that includes a live number you did not just look up via a tool call this turn.',
  inputSchema: z.object({
    claim: z
      .string()
      .min(1)
      .describe(
        'The quantitative claim you intend to state (e.g. "this week CPA is $47", "3 Meta campaigns are active").',
      ),
    source: z
      .string()
      .min(1)
      .describe(
        'The tool name / data source that backs this value (e.g. "get_ad_performance", "list_campaigns", "integration_manifest"). Use "no_source" if you did not actually look it up.',
      ),
    confidence: z
      .enum(['verified', 'estimated', 'unknown'])
      .describe(
        'verified = sourced from a tool call this turn; estimated = derived from briefing/memory and may be stale; unknown = you do not actually have this value.',
      ),
  }),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    // Single-line JSON for Cloud Run auto-parsing into structured fields.
    // event=ground_claim is the metric filter; confidence is the label.
    try {
      console.warn(
        JSON.stringify({
          event: 'ground_claim',
          client: ctx.client,
          claim: input.claim.slice(0, 200),
          source: input.source.slice(0, 80),
          confidence: input.confidence,
          timestamp: new Date().toISOString(),
        }),
      )
    } catch {
      // Logging must not block the tool call.
    }

    if (input.confidence === 'unknown' || input.source === 'no_source') {
      return toolOk(
        `UNGROUNDED — do not state "${input.claim}". Tell the user you do not have the data, then either dispatch a data-fetching tool (e.g. get_ad_performance, list_campaigns) or ask them to clarify what timeframe / scope they want measured.`,
      )
    }
    if (input.confidence === 'estimated') {
      return toolOk(
        `ESTIMATED — proceed only if you mark the value as approximate. Cite source: ${input.source}. Note: this came from briefing/memory and may be stale; if precision matters, dispatch ${input.source} for the current value.`,
      )
    }
    return toolOk(
      `GROUNDED — proceed with claim, attributing to source: ${input.source}.`,
    )
  },
})
