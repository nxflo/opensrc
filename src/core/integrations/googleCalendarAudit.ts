import { existsSync } from 'fs'
import { appendFile, mkdir, readFile } from 'fs/promises'
import { join } from 'path'
import { getClientDir } from '../memory/clientMemory.js'

export type GoogleCalendarAuditAction =
  | 'connect_initiated'
  | 'connect_succeeded'
  | 'connect_failed'
  | 'disconnect'
  | 'gmail_list_messages'
  | 'gmail_send_message'
  | 'drive_list_files'
  | 'drive_create_file'
  | 'sheets_read_values'
  | 'sheets_write_values'

export interface GoogleCalendarAuditEvent {
  at: string
  client: string
  action: GoogleCalendarAuditAction
  actor?: string
  source?: string
  ip?: string
  email?: string
  detail?: string
}

const AUDIT_DIR = 'audit'
const AUDIT_FILE = 'google_calendar.audit.jsonl'

function getAuditPath(client: string): string {
  return join(getClientDir(client), AUDIT_DIR, AUDIT_FILE)
}

export async function appendGoogleCalendarAuditEvent(
  client: string,
  event: Omit<GoogleCalendarAuditEvent, 'at' | 'client'> & { at?: string },
): Promise<void> {
  const at = event.at ?? new Date().toISOString()
  const record: GoogleCalendarAuditEvent = {
    at,
    client,
    action: event.action,
    actor: event.actor,
    source: event.source,
    ip: event.ip,
    email: event.email,
    detail: event.detail,
  }

  const path = getAuditPath(client)
  await mkdir(join(getClientDir(client), AUDIT_DIR), { recursive: true })
  await appendFile(path, `${JSON.stringify(record)}\n`, { encoding: 'utf-8', mode: 0o600 })
}

export async function listGoogleCalendarAuditEvents(client: string, limit = 20): Promise<GoogleCalendarAuditEvent[]> {
  if (limit <= 0) return []
  const path = getAuditPath(client)
  if (!existsSync(path)) return []

  let raw = ''
  try {
    raw = await readFile(path, 'utf-8')
  } catch {
    return []
  }

  const out: GoogleCalendarAuditEvent[] = []
  const lines = raw.split('\n')
  for (let i = lines.length - 1; i >= 0 && out.length < limit; i--) {
    const line = lines[i]?.trim()
    if (!line) continue
    try {
      const parsed = JSON.parse(line) as Partial<GoogleCalendarAuditEvent>
      if (typeof parsed.at !== 'string' || typeof parsed.client !== 'string' || typeof parsed.action !== 'string') continue
      out.push({
        at: parsed.at,
        client: parsed.client,
        action: parsed.action as GoogleCalendarAuditAction,
        actor: typeof parsed.actor === 'string' ? parsed.actor : undefined,
        source: typeof parsed.source === 'string' ? parsed.source : undefined,
        ip: typeof parsed.ip === 'string' ? parsed.ip : undefined,
        email: typeof parsed.email === 'string' ? parsed.email : undefined,
        detail: typeof parsed.detail === 'string' ? parsed.detail : undefined,
      })
    } catch {
      // ignore malformed lines
    }
  }

  return out
}
