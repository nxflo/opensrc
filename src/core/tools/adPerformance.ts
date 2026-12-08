import { existsSync } from 'fs'
import { readdir, stat } from 'fs/promises'
import { join } from 'path'
import { z } from 'zod'
import { saveMemoryFile, getMemoryDir, getMemoryFile } from '../memory/clientMemory.js'
import { defineTool, toolOk } from './types.js'
import { MEMORY_CATEGORY, normalizeMemoryFileId } from '../memory/taxonomy.js'

export interface AdCampaignRow {
  campaign: string
  platform: 'all' | 'facebook' | 'instagram' | 'threads'
  spend: number
  reach: number
  impressions: number
  frequency: number
  linkClicks: number
  cpcLinkClick: number | null
  clicksAll: number
  cpcAll: number | null
  ctrAll: number
  cpm: number
  period?: string
}

export interface AdPerformanceReport {
  account: string
  currency: string
  period: string
  rows: AdCampaignRow[]
  notes?: string
}

export const AdCampaignRowSchema = z.object({
  campaign: z.string().min(1),
  platform: z.enum(['all', 'facebook', 'instagram', 'threads']),
  spend: z.number(),
  reach: z.number(),
  impressions: z.number(),
  frequency: z.number(),
  linkClicks: z.number(),
  cpcLinkClick: z.number().nullable(),
  clicksAll: z.number(),
  cpcAll: z.number().nullable(),
  ctrAll: z.number(),
  cpm: z.number(),
  period: z.string().optional(),
})

export const AdPerformanceReportSchema = z.object({
  account: z.string().min(1),
  currency: z.string().min(1),
  period: z.string().min(1),
  rows: z.array(AdCampaignRowSchema).min(1),
  notes: z.string().optional(),
})

export const GetAdPerformanceInputSchema = z.object({
  period: z.string().optional(),
})

function formatReport(report: AdPerformanceReport): string {
  const allRows = report.rows.filter(r => r.platform === 'all')
  const totalSpend = allRows.reduce((s, r) => s + r.spend, 0)
  const totalClicks = allRows.reduce((s, r) => s + r.linkClicks, 0)
  const avgCTR = allRows.length > 0
    ? (allRows.reduce((s, r) => s + r.ctrAll, 0) / allRows.length).toFixed(2)
    : '0.00'

  const campaignRows = allRows
    .map(r =>
      `| ${r.campaign} | $${r.spend.toFixed(2)} | ${r.reach.toLocaleString()} | ${r.linkClicks} | $${r.cpcLinkClick?.toFixed(2) ?? '—'} | ${r.ctrAll.toFixed(2)}% | $${r.cpm.toFixed(2)} |`
    )
    .join('\n')

  const platformRows = report.rows
    .filter(r => r.platform !== 'all')
    .map(r =>
      `| ${r.campaign} | ${r.platform} | $${r.spend.toFixed(2)} | ${r.linkClicks} | $${r.cpcLinkClick?.toFixed(2) ?? '—'} | ${r.ctrAll.toFixed(2)}% |`
    )
    .join('\n')

  return `## Ad Performance Report

**Account:** ${report.account}
**Period:** ${report.period}
**Total Spend:** $${totalSpend.toFixed(2)} | **Total Link Clicks:** ${totalClicks} | **Avg CTR:** ${avgCTR}%

### Campaign Summary

| Campaign | Spend | Reach | Link Clicks | CPC | CTR | CPM |
|---|---|---|---|---|---|---|
${campaignRows}

### Platform Breakdown

| Campaign | Platform | Spend | Link Clicks | CPC | CTR |
|---|---|---|---|---|---|
${platformRows}
${report.notes ? `\n### Notes\n${report.notes}` : ''}
`
}

export async function saveAdPerformance(client: string, report: AdPerformanceReport): Promise<void> {
  const content = formatReport(report)
  const period = normalizeMemoryFileId(report.period, 'period')
  await saveMemoryFile(client, report.period, content, MEMORY_CATEGORY.campaign, `ad_performance_${period}`)
}

export async function getAdPerformance(client: string, period?: string): Promise<string | null> {
  if (period) {
    const normalizedPeriod = normalizeMemoryFileId(period, 'period')
    return getMemoryFile(client, `ad_performance_${normalizedPeriod}`)
  }

  const legacy = await getMemoryFile(client, 'ad_performance')
  if (legacy) return legacy

  const memoryDir = getMemoryDir(client)
  if (!existsSync(memoryDir)) return null

  let files: string[] = []
  try {
    files = await readdir(memoryDir)
  } catch {
    return null
  }

  const candidates = await Promise.all(
    files
      .filter(file => /^ad_performance_.+\.md$/i.test(file))
      .map(async (file) => {
        try {
          const filePath = join(memoryDir, file)
          const metadata = await stat(filePath)
          return { file, updatedAt: metadata.mtimeMs }
        } catch {
          return null
        }
      }),
  )

  const latest = candidates
    .filter((item): item is { file: string; updatedAt: number } => item !== null)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]

  if (!latest) return null
  return getMemoryFile(client, latest.file.replace(/\.md$/i, ''))
}

export const saveAdPerformanceTool = defineTool({
  name: 'save_ad_performance',
  description: 'Save a paid ad performance report (Facebook, Instagram, etc.) to client memory.',
  inputSchema: AdPerformanceReportSchema,
  isConcurrencySafe: () => false,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    await saveAdPerformance(ctx.client, input)
    return toolOk(`Ad performance report for "${input.period}" saved.`)
  },
})

export const getAdPerformanceTool = defineTool({
  name: 'get_ad_performance',
  description: 'Retrieve a saved ad performance report for this client.',
  inputSchema: GetAdPerformanceInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async (input, ctx) => {
    const report = await getAdPerformance(ctx.client, input.period)
    return toolOk(report ?? 'No ad performance data saved yet.')
  },
})
