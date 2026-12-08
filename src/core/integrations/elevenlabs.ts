import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { getNxfloHomeDir } from '../../shared/config/paths.js'

const API_BASE = 'https://api.elevenlabs.io/v1'

export interface NarrateOptions {
  text: string
  voiceId?: string
  modelId?: string
  stability?: number
  similarityBoost?: number
  style?: number
  useSpeakerBoost?: boolean
}

export interface NarrateResult {
  filePath: string
  sizeBytes: number
  voiceId: string
  modelId: string
}

export interface SynthesizeAudioResult {
  audio: Buffer
  sizeBytes: number
  voiceId: string
  modelId: string
  contentType: string
}

const DEFAULT_VOICE_ID = 'EXAVITQu4vr4xnSDxMaL'
const DEFAULT_MODEL_ID = 'eleven_turbo_v2_5'

export const VOICE_PRESETS: Record<string, string> = {
  nova: 'EXAVITQu4vr4xnSDxMaL',
  rachel: '21m00Tcm4TlvDq8ikWAM',
  adam: 'pNInz6obpgDQGcFmaJgB',
  bella: 'pMsXgVXv3BLzUgSXRplE',
  antoni: 'ErXwobaYiN019PkySvjV',
  josh: 'TxGEqnHWrfWFTfGW9XjX',
}

function getApiKey(): string {
  const key = process.env.ELEVENLABS_API_KEY ?? process.env.NXFLO_ELEVENLABS_API_KEY ?? ''
  if (!key) throw new Error('ELEVENLABS_API_KEY not set. Set ELEVENLABS_API_KEY (or NXFLO_ELEVENLABS_API_KEY) in the daemon environment.')
  return key
}

export function resolveVoiceId(voice?: string): string {
  if (!voice) return DEFAULT_VOICE_ID
  if (VOICE_PRESETS[voice.toLowerCase()]) return VOICE_PRESETS[voice.toLowerCase()]
  return voice
}

export async function synthesizeAudio(options: NarrateOptions): Promise<SynthesizeAudioResult> {
  const apiKey = getApiKey()
  const voiceId = resolveVoiceId(options.voiceId)
  const modelId = options.modelId ?? DEFAULT_MODEL_ID

  const body = {
    text: options.text,
    model_id: modelId,
    voice_settings: {
      stability: options.stability ?? 0.5,
      similarity_boost: options.similarityBoost ?? 0.75,
      style: options.style ?? 0,
      use_speaker_boost: options.useSpeakerBoost ?? true,
    },
  }

  const res = await fetch(`${API_BASE}/text-to-speech/${voiceId}`, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      'Accept': 'audio/mpeg',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  })

  if (!res.ok) {
    const errText = await res.text().catch(() => '')
    throw new Error(`ElevenLabs TTS failed: HTTP ${res.status} ${errText.slice(0, 200)}`)
  }

  const buffer = Buffer.from(await res.arrayBuffer())
  return {
    audio: buffer,
    sizeBytes: buffer.length,
    voiceId,
    modelId,
    contentType: 'audio/mpeg',
  }
}

export async function synthesize(client: string, name: string, options: NarrateOptions): Promise<NarrateResult> {
  const result = await synthesizeAudio(options)
  const dir = join(getNxfloHomeDir(), 'clients', client, 'audio')
  await mkdir(dir, { recursive: true })
  const safeName = name.replace(/[^a-z0-9_-]+/gi, '_').slice(0, 60)
  const filePath = join(dir, `${Date.now()}_${safeName}.mp3`)
  await writeFile(filePath, result.audio)

  return {
    filePath,
    sizeBytes: result.sizeBytes,
    voiceId: result.voiceId,
    modelId: result.modelId,
  }
}

export async function listVoices(): Promise<Array<{ voice_id: string; name: string; category?: string }>> {
  const apiKey = getApiKey()
  const res = await fetch(`${API_BASE}/voices`, {
    headers: { 'xi-api-key': apiKey, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`ElevenLabs voices list failed: HTTP ${res.status}`)
  const data = await res.json() as { voices?: Array<{ voice_id: string; name: string; category?: string }> }
  return data.voices ?? []
}

export async function getUsage(): Promise<{ characterCount: number; characterLimit: number; resetUnix?: number }> {
  const apiKey = getApiKey()
  const res = await fetch(`${API_BASE}/user/subscription`, {
    headers: { 'xi-api-key': apiKey, 'Accept': 'application/json' },
    signal: AbortSignal.timeout(15_000),
  })
  if (!res.ok) throw new Error(`ElevenLabs usage check failed: HTTP ${res.status}`)
  const data = await res.json() as { character_count?: number; character_limit?: number; next_character_count_reset_unix?: number }
  return {
    characterCount: data.character_count ?? 0,
    characterLimit: data.character_limit ?? 0,
    resetUnix: data.next_character_count_reset_unix,
  }
}
