/** Deployment-level settings read from the environment: the public base URL and env lists. */

import pkg from '../../../package.json'

/**
 * The public base URL of this deployment, without a trailing slash.
 * Precedence: `PUBLIC_URL` (trimmed; empty = unset) → `http://localhost:<PORT>` (PORT default 3001).
 */
export function getPublicUrl(): string {
  const configured = process.env.PUBLIC_URL?.trim()
  return (configured || `http://localhost:${process.env.PORT ?? '3001'}`).replace(/\/+$/, '')
}

/** Hostname of the public base URL, lowercased; '' when PUBLIC_URL is not a valid URL. */
export function getPublicHostname(): string {
  try {
    return new URL(getPublicUrl()).hostname.toLowerCase()
  } catch {
    return ''
  }
}

/** The GCP project for Vertex AI calls (VERTEX_PROJECT). There is no default project. */
export function requireVertexProject(): string {
  const project = process.env.VERTEX_PROJECT?.trim()
  if (!project) throw new Error('VERTEX_PROJECT is required when USE_VERTEX=1 and for Vertex AI embeddings.')
  return project
}

/**
 * User-Agent sent to the public geo services behind Intel (Nominatim, Overpass).
 * `NXFLO_INTEL_USER_AGENT` (trimmed) → the project's own identifier, which carries no contact address.
 */
export function getIntelUserAgent(): string {
  return process.env.NXFLO_INTEL_USER_AGENT?.trim() || `nxflo/${pkg.version} (+https://github.com/nxflo/opensrc)`
}

/** A comma- or whitespace-separated env list, trimmed, empty entries dropped. Unset = []. */
export function readEnvList(name: string): string[] {
  return (process.env[name] ?? '').split(/[\s,]+/).filter(Boolean)
}
