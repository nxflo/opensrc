import { describe, expect, test } from 'bun:test'
import { buildNaturalToolInput, type ChatCommandInputTarget } from '../src/apps/web/chatCommandInputs.js'

function command(code: string, tool: string, requiresInput = true): ChatCommandInputTarget {
  return {
    code,
    tool,
    label: code,
    requiresInput,
    example: `${code} plain English example`,
  }
}

describe('chat command natural-language input', () => {
  test('builds narrate input from client-facing voiceover text', () => {
    const result = buildNaturalToolInput(
      command('/op-voiceover', 'narrate'),
      'Read this in Rachel voice and save as launch intro: Welcome to NXFLO.',
    )

    expect(result).toEqual({
      toolInput: {
        text: 'Welcome to NXFLO.',
        name: 'launch intro',
        voice: 'rachel',
      },
    })
  })

  test('builds Gmail send input without exposing structured syntax', () => {
    const result = buildNaturalToolInput(
      command('/op-gmail-send', 'google_gmail_send_message'),
      'Email lead@example.com with subject Quick follow-up and say: Can we lock a time this week?',
    )

    expect(result).toEqual({
      toolInput: {
        to: ['lead@example.com'],
        subject: 'Quick follow-up',
        textBody: 'Can we lock a time this week?',
      },
    })
  })

  test('builds approved Meta campaign input from natural language', () => {
    const result = buildNaturalToolInput(
      command('/op-meta-create-campaign', 'meta_ads_create_campaign'),
      'Create a paused lead campaign in ad account act_123456789 named Spring lead gen with a $50 daily budget.',
    )

    expect('toolInput' in result ? result.toolInput : {}).toMatchObject({
      adAccountId: 'act_123456789',
      name: 'Spring lead gen',
      objective: 'OUTCOME_LEADS',
      dailyBudgetCents: 5000,
    })
  })

  test('returns plain-language missing-detail errors', () => {
    const result = buildNaturalToolInput(
      command('/op-sheets-read', 'google_sheets_read_values'),
      'Read the campaign sheet.',
    )

    expect(result).toEqual({ error: 'Include the Google Sheet ID or URL.' })
    expect('error' in result ? result.error : '').not.toContain('JSON')
    expect('error' in result ? result.error : '').not.toContain('{')
  })

  test('parses ad performance metrics from natural language', () => {
    const result = buildNaturalToolInput(
      command('/op-metrics-log', 'save_ad_performance'),
      'April 2026, campaign Spring Push, spend $500, reach 12000, impressions 18000, clicks 260, CTR 1.89, CPM $27.78.',
    )

    expect('toolInput' in result ? result.toolInput : {}).toMatchObject({
      period: 'April 2026',
      rows: [{
        campaign: 'Spring Push',
        spend: 500,
        reach: 12000,
        impressions: 18000,
        linkClicks: 260,
        ctrAll: 1.89,
        cpm: 27.78,
      }],
    })
  })
})
