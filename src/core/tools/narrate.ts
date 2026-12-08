import { z } from 'zod'
import { defineTool, toolOk, toolError } from './types.js'
import { synthesize, listVoices, getUsage, VOICE_PRESETS } from '../integrations/elevenlabs.js'

const NarrateInputSchema = z.object({
  text: z.string().min(1).max(5000).describe('Script text to narrate. Keep under 5000 characters per call.'),
  name: z.string().min(1).max(60).describe('Short label for the output file, e.g. "acme_reel_hook" or "intake_greeting".'),
  voice: z.string().optional().describe(`Voice preset name (${Object.keys(VOICE_PRESETS).join(', ')}) or a raw ElevenLabs voice_id. Defaults to "nova".`),
  model: z.string().optional().describe('ElevenLabs model id. Defaults to eleven_turbo_v2_5 (low latency).'),
  stability: z.number().min(0).max(1).optional().describe('Voice stability (0 = expressive, 1 = monotone). Default 0.5.'),
  similarityBoost: z.number().min(0).max(1).optional().describe('Similarity to base voice. Default 0.75.'),
  style: z.number().min(0).max(1).optional().describe('Style exaggeration. Default 0.'),
})

export const narrateTool = defineTool({
  name: 'narrate',
  description: 'Generate an audio voiceover (MP3) from text using ElevenLabs TTS. Returns the saved file path. Use for reel voiceovers, ad scripts, phone greetings, intros. Voice presets: nova (default, professional female), rachel, adam, bella, antoni, josh. Pass a raw voice_id for custom voices.',
  inputSchema: NarrateInputSchema,
  isConcurrencySafe: () => true,
  isReadOnly: () => false,
  execute: async (input, ctx) => {
    try {
      const result = await synthesize(ctx.client, input.name, {
        text: input.text,
        voiceId: input.voice,
        modelId: input.model,
        stability: input.stability,
        similarityBoost: input.similarityBoost,
        style: input.style,
      })
      const kb = (result.sizeBytes / 1024).toFixed(0)
      return toolOk(
        `Narration saved: ${result.filePath}\n` +
        `Size: ${kb} KB  |  Voice: ${result.voiceId}  |  Model: ${result.modelId}\n` +
        `Characters used: ${input.text.length}`,
        { filePath: result.filePath, sizeBytes: result.sizeBytes, voiceId: result.voiceId },
      )
    } catch (err) {
      return toolError(`Narrate failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})

export const listVoicesTool = defineTool({
  name: 'list_voices',
  description: 'List all ElevenLabs voices available in your workspace (both presets and cloned custom voices). Use when the user asks about available voices or wants to pick one.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async () => {
    try {
      const voices = await listVoices()
      const presetNames = Object.keys(VOICE_PRESETS)
      const lines = [
        `## Voice presets (shortcuts)`,
        ...presetNames.map((n) => `- **${n}** → ${VOICE_PRESETS[n]}`),
        ``,
        `## All workspace voices (${voices.length})`,
        ...voices.map((v) => `- **${v.name}** (${v.category ?? 'custom'}) → \`${v.voice_id}\``),
      ]
      return toolOk(lines.join('\n'), { voices })
    } catch (err) {
      return toolError(`list_voices failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})

export const voiceUsageTool = defineTool({
  name: 'voice_usage',
  description: 'Check ElevenLabs character usage and remaining credits for the current billing period.',
  inputSchema: z.object({}),
  isConcurrencySafe: () => true,
  isReadOnly: () => true,
  execute: async () => {
    try {
      const usage = await getUsage()
      const pct = usage.characterLimit > 0 ? ((usage.characterCount / usage.characterLimit) * 100).toFixed(1) : 'n/a'
      const reset = usage.resetUnix ? new Date(usage.resetUnix * 1000).toISOString() : 'unknown'
      return toolOk(
        `ElevenLabs usage: ${usage.characterCount.toLocaleString()} / ${usage.characterLimit.toLocaleString()} chars (${pct}%)\n` +
        `Resets: ${reset}`,
        usage,
      )
    } catch (err) {
      return toolError(`voice_usage failed: ${err instanceof Error ? err.message : String(err)}`)
    }
  },
})
