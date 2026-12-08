import { describe, expect, it } from 'bun:test'
import {
  inferDisposition,
  leadDispositionFromFormPayload,
  leadDispositionFromUnknownWebhook,
  leadDispositionFromPipedrive,
} from '../src/core/storage/postgres/leadDispositions.js'

describe('lead disposition normalization', () => {
  it('maps website form payloads into workspace-scoped rows', () => {
    const input = leadDispositionFromFormPayload('acme-plumbing', {
      submission_id: 'abc123',
      name: 'Sam Customer',
      email: 'SAM@EXAMPLE.COM',
      phone: '(480) 555-0199',
      service_type: 'Water heater replacement',
      city: 'Springfield',
      zip: '62701',
      message: 'Need a 50 gallon unit quoted.',
      utm_source: 'google',
      created_at: 'not a date',
    })

    expect(input.client).toBe('acme-plumbing')
    expect(input.source).toBe('website_form')
    expect(input.sourceId).toBe('website_form:abc123')
    expect(input.email).toBe('sam@example.com')
    expect(input.service).toBe('Water heater replacement')
    expect(input.utm).toEqual({ utm_source: 'google' })
    expect(input.submittedAt).toBeNull()
  })

  it('infers static dispositions from CRM status and stage names', () => {
    expect(inferDisposition({ status: 'won' })).toBe('won')
    expect(inferDisposition({ status: 'lost' })).toBe('lost')
    expect(inferDisposition({ stageName: 'Estimate Scheduled' })).toBe('estimate_scheduled')
    expect(inferDisposition({ stageName: 'Quote Sent' })).toBe('estimate_sent')
    expect(inferDisposition({ stageId: '20' })).toBe('new')
  })

  it('maps Pipedrive deals without dropping raw form fields', () => {
    const input = leadDispositionFromPipedrive(
      'acme-plumbing',
      { entity: 'deal', action: 'change', id: '42', timestamp: '2026-05-01T12:00:00Z' },
      {
        leadId: '42',
        email: 'lead@example.com',
        phone: '4805550100',
        value: 4500,
        currency: 'USD',
        raw: {
          id: 42,
          title: 'Water heater form - Riverton',
          person_name: 'Riverton Lead',
          stage_id: 20,
          pipeline_id: 4,
          add_time: '2026-05-01 12:00:00',
          source_name: 'acme-plumbing.example',
        },
      },
      { stageName: 'New Lead' },
    )

    expect(input.source).toBe('pipedrive')
    expect(input.sourceId).toBe('deal:42')
    expect(input.contactName).toBe('Riverton Lead')
    expect(input.pipelineId).toBe('4')
    expect(input.disposition).toBe('new')
    expect(input.dealValue).toBe(4500)
  })

  it('stores only bounded scalar fields from generic website webhooks', () => {
    const input = leadDispositionFromUnknownWebhook('acme-plumbing', 'website-form', {
      fields: [
        { label: 'Email Address', value: 'SAM@EXAMPLE.COM' },
        { label: 'Service Needed', value: 'Water heater replacement' },
      ],
      nested: { shouldNotPersist: 'secret' },
      event: 'form_submission',
    })

    expect(input).not.toBeNull()
    expect(input?.email).toBe('sam@example.com')
    expect(input?.raw.Email_Address).toBe('SAM@EXAMPLE.COM')
    expect(input?.raw.Service_Needed).toBe('Water heater replacement')
    expect(input?.raw.nested).toBeUndefined()
  })
})
