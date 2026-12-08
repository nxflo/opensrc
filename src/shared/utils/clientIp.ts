/**
 * Resolve the real client IP from an `X-Forwarded-For` header value.
 *
 * Behind a trusted proxy (Cloud Run / Google Front End) the socket peer address
 * is the proxy, not the visitor — every request shares one address. The platform
 * sets `X-Forwarded-For` with the original client as the left-most entry, so we
 * key per-IP rate limits and the widget deviation cooldown off that instead.
 *
 * Caveat: the left-most entry is client-supplied and therefore spoofable, so this
 * is rate-limit GRANULARITY, not a hard security boundary — an abuser can rotate
 * fake values to dodge their own per-IP throttle. The per-client limit, per-message
 * budget ceiling, and monthly cap remain the model-independent floor. What this
 * fixes is the worse failure: without it, one abusive visitor's cooldown keys on
 * the shared proxy IP and would redirect EVERY visitor of that client.
 *
 * Returns the trimmed left-most entry, or `null` when there is no usable value so
 * the caller can fall back to the socket address (local/dev, or no proxy in front).
 */
export function clientIpFromForwardedFor(xff: string | null | undefined): string | null {
  if (!xff) return null
  const first = xff.split(',')[0]?.trim()
  return first ? first : null
}
