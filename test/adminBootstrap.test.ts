import { describe, expect, test } from 'bun:test'
import { createBootstrapRequestValidator, validateBootstrapRequest } from '../src/apps/daemon/bootstrap.js'

function bootstrapRequest(host: string): Request {
  return new Request('http://nxflo.local/api/admin/setup', {
    method: 'POST',
    headers: { host },
  })
}

describe('admin bootstrap validation', () => {
  test('configured bootstrap token requires a provided token', () => {
    const result = validateBootstrapRequest(bootstrapRequest('app.nxflo.io'), {}, {
      configuredToken: 'bootstrap-secret',
      nodeEnv: 'production',
    })

    expect(result).toEqual({
      ok: false,
      status: 403,
      error: 'Bootstrap token required. Provide X-Bootstrap-Token.',
    })
  })

  test('configured bootstrap token accepts current and legacy headers', () => {
    const validator = createBootstrapRequestValidator({
      configuredToken: 'bootstrap-secret',
      nodeEnv: 'production',
    })

    expect(validator(new Request('http://nxflo.local/api/admin/setup', {
      method: 'POST',
      headers: { 'x-bootstrap-token': ' bootstrap-secret ' },
    }), {})).toEqual({ ok: true })
    expect(validator(new Request('http://nxflo.local/api/admin/setup', {
      method: 'POST',
      headers: { 'x-nxflo-bootstrap-token': 'bootstrap-secret' },
    }), {})).toEqual({ ok: true })
  })

  test('configured bootstrap token rejects mismatches and gives header precedence over body', () => {
    const validator = createBootstrapRequestValidator({
      configuredToken: 'bootstrap-secret',
      nodeEnv: 'production',
    })

    const result = validator(new Request('http://nxflo.local/api/admin/setup', {
      method: 'POST',
      headers: { 'x-bootstrap-token': 'wrong-token-value' },
    }), { bootstrapToken: 'bootstrap-secret' })

    expect(result).toEqual({
      ok: false,
      status: 403,
      error: 'Invalid bootstrap token.',
    })
  })

  test('configured bootstrap token accepts body fallback when no header is present', () => {
    const result = validateBootstrapRequest(bootstrapRequest('app.nxflo.io'), {
      bootstrapToken: ' bootstrap-secret ',
    }, {
      configuredToken: 'bootstrap-secret',
      nodeEnv: 'production',
    })

    expect(result).toEqual({ ok: true })
  })

  test('missing configured token allows localhost development but locks production', () => {
    expect(validateBootstrapRequest(bootstrapRequest('localhost:3001'), {}, {
      configuredToken: '',
      nodeEnv: 'development',
    })).toEqual({ ok: true })

    expect(validateBootstrapRequest(bootstrapRequest('localhost:3001'), {}, {
      configuredToken: '',
      nodeEnv: 'production',
    })).toEqual({
      ok: false,
      status: 503,
      error: 'Admin bootstrap is locked. Set NXFLO_ADMIN_BOOTSTRAP_TOKEN in the server environment.',
    })
  })

  test('missing configured token locks non-local development hosts', () => {
    const result = validateBootstrapRequest(bootstrapRequest('staging.nxflo.io'), {}, {
      configuredToken: '',
      nodeEnv: 'development',
    })

    expect(result).toEqual({
      ok: false,
      status: 503,
      error: 'Admin bootstrap is locked. Set NXFLO_ADMIN_BOOTSTRAP_TOKEN in the server environment.',
    })
  })
})
