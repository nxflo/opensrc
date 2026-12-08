interface ActionCard {
  kind: 'calendar' | 'drive' | 'link'
  title: string
  href: string
  meta: string[]
  actionLabel: string
}

function safeHref(value: string): string | null {
  try {
    const url = new URL(value.trim())
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : null
  } catch {
    return null
  }
}

function parsePipeParts(line: string): { title: string; fields: Map<string, string> } | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('- ')) return null
  const parts = trimmed.slice(2).split('|').map(part => part.trim()).filter(Boolean)
  if (parts.length === 0) return null
  const fields = new Map<string, string>()
  for (const part of parts.slice(1)) {
    const idx = part.indexOf(':')
    if (idx <= 0) continue
    fields.set(part.slice(0, idx).trim(), part.slice(idx + 1).trim())
  }
  return { title: parts[0], fields }
}

export function extractActionCards(text: string): ActionCard[] {
  const cards: ActionCard[] = []
  const lines = text.split('\n')

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    const parsed = parsePipeParts(line)
    if (parsed) {
      const href = safeHref(parsed.fields.get('link') ?? '')
      if (href) {
        const isCalendar = parsed.fields.has('start') || href.includes('calendar.google.com')
        const isDrive = parsed.fields.has('mime') || href.includes('docs.google.com') || href.includes('drive.google.com')
        cards.push({
          kind: isCalendar ? 'calendar' : isDrive ? 'drive' : 'link',
          title: parsed.title,
          href,
          actionLabel: isCalendar ? 'Open event' : isDrive ? 'Open file' : 'Open link',
          meta: [
            parsed.fields.get('start') ? `start: ${parsed.fields.get('start')}` : '',
            parsed.fields.get('end') ? `end: ${parsed.fields.get('end')}` : '',
            parsed.fields.get('location') ? `location: ${parsed.fields.get('location')}` : '',
            parsed.fields.get('owner') ? `owner: ${parsed.fields.get('owner')}` : '',
            parsed.fields.get('modified') ? `modified: ${parsed.fields.get('modified')}` : '',
            parsed.fields.get('mime') ? `type: ${parsed.fields.get('mime')}` : '',
          ].filter(Boolean),
        })
      }
      continue
    }

    const viewMatch = line.match(/^View:\s+(https?:\/\/\S+)/)
    if (viewMatch) {
      const href = safeHref(viewMatch[1])
      const previousLine = lines.slice(0, i).reverse().find(candidate => candidate.trim().length > 0)?.trim()
      const createdMatch = previousLine?.match(/^Created event "(.+)" \(id:/)
      if (href) {
        cards.push({
          kind: 'calendar',
          title: createdMatch?.[1] ?? 'Google Calendar event',
          href,
          actionLabel: 'Open event',
          meta: [],
        })
      }
      continue
    }

    const createdDriveMatch = line.match(/^Google Drive file created:\s+(.+)/)
    if (createdDriveMatch) {
      const linkLine = lines.slice(i + 1, i + 4).find(candidate => candidate.trim().startsWith('link: '))
      const href = safeHref(linkLine?.trim().slice('link: '.length) ?? '')
      if (href) {
        cards.push({
          kind: 'drive',
          title: createdDriveMatch[1],
          href,
          actionLabel: 'Open file',
          meta: [],
        })
      }
    }
  }

  const seen = new Set<string>()
  return cards.filter(card => {
    const key = `${card.href}|${card.title}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  }).slice(0, 8)
}

export function stripActionCardLinks(text: string): string {
  return text
    .split('\n')
    .filter(line => !line.trim().startsWith('View: '))
    .map(line => line.replace(/\s+\|\s+link:\s+https?:\/\/\S+/, '').replace(/^link:\s+https?:\/\/\S+$/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function ActionCards({ text }: { text: string }) {
  const cards = extractActionCards(text)
  if (cards.length === 0) return null

  return (
    <div className="action-card-stack">
      {cards.map((card, idx) => (
        <a
          key={`${card.href}-${idx}`}
          className={`action-card action-card-${card.kind}`}
          href={card.href}
          target="_blank"
          rel="noopener noreferrer"
        >
          <span className="action-card-main">
            <span className="action-card-kind">{card.kind}</span>
            <span className="action-card-title">{card.title}</span>
            {card.meta.length > 0 && (
              <span className="action-card-meta">
                {card.meta.slice(0, 3).map(item => (
                  <span key={item}>{item}</span>
                ))}
              </span>
            )}
          </span>
          <span className="action-card-open">{card.actionLabel}</span>
        </a>
      ))}
    </div>
  )
}
