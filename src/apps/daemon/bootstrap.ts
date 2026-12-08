import { timingSafeEqual } from 'crypto'

export type BootstrapValidationResult =
  | { ok: true }
  | { ok: false; status: number; error: string }

export interface BootstrapValidationOptions {
  configuredToken: string
  nodeEnv?: string
}

export interface BootstrapRequestBody {
  bootstrapToken?: string
}

export function createBootstrapRequestValidator(
  options: BootstrapValidationOptions,
): (req: Request, body: BootstrapRequestBody) => BootstrapValidationResult {
  const configuredToken = options.configuredToken.trim()
  const nodeEnv = options.nodeEnv
  return (req, body) => validateBootstrapRequest(req, body, { configuredToken, nodeEnv })
}

export function validateBootstrapRequest(
  req: Request,
  body: BootstrapRequestBody,
  options: BootstrapValidationOptions,
): BootstrapValidationResult {
  const configuredToken = options.configuredToken.trim()
  if (configuredToken) return validateConfiguredToken(req, body, configuredToken)
  if (isLocalDevBootstrapRequest(req, options.nodeEnv)) return { ok: true }
  return {
    ok: false,
    status: 503,
    error: 'Admin bootstrap is locked. Set NXFLO_ADMIN_BOOTSTRAP_TOKEN in the server environment.',
  }
}

function validateConfiguredToken(
  req: Request,
  body: BootstrapRequestBody,
  configuredToken: string,
): BootstrapValidationResult {
  const provided = getBootstrapToken(req, body)
  if (!provided) {
    return {
      ok: false,
      status: 403,
      error: 'Bootstrap token required. Provide X-Bootstrap-Token.',
    }
  }
  if (!constantTimeEquals(configuredToken, provided)) {
    return {
      ok: false,
      status: 403,
      error: 'Invalid bootstrap token.',
    }
  }
  return { ok: true }
}

function getBootstrapToken(req: Request, body: BootstrapRequestBody): string {
  const headerToken = req.headers.get('x-bootstrap-token') ?? req.headers.get('x-nxflo-bootstrap-token') ?? ''
  if (headerToken.trim()) return headerToken.trim()
  return body.bootstrapToken?.trim() ?? ''
}

function constantTimeEquals(expected: string, provided: string): boolean {
  if (!expected || !provided) return false
  if (expected.length !== provided.length) return false
  return timingSafeEqual(Buffer.from(expected), Buffer.from(provided))
}

function isLocalDevBootstrapRequest(req: Request, nodeEnv?: string): boolean {
  if (nodeEnv === 'production') return false
  const host = (req.headers.get('host') ?? '').toLowerCase()
  return host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]')
}
