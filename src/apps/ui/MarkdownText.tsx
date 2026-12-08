
import { Box, Text } from 'ink'

// ── Inline parser ──────────────────────────────────────────────────────────

type Span =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold_italic'; text: string }

function parseInline(raw: string): Span[] {
  const spans: Span[] = []
  // Order matters: bold+italic before bold before italic
  const re = /(\*\*\*(.+?)\*\*\*|\*\*(.+?)\*\*|\*(.+?)\*|_(.+?)_|`(.+?)`)/g
  let last = 0
  let m: RegExpExecArray | null

  while ((m = re.exec(raw)) !== null) {
    if (m.index > last) spans.push({ type: 'text', text: raw.slice(last, m.index) })

    if (m[2])      spans.push({ type: 'bold_italic', text: m[2] })
    else if (m[3]) spans.push({ type: 'bold', text: m[3] })
    else if (m[4]) spans.push({ type: 'italic', text: m[4] })
    else if (m[5]) spans.push({ type: 'italic', text: m[5] })
    else if (m[6]) spans.push({ type: 'code', text: m[6] })

    last = m.index + m[0].length
  }

  if (last < raw.length) spans.push({ type: 'text', text: raw.slice(last) })
  return spans
}

function InlineLine({ text }: { text: string }) {
  const spans = parseInline(text)
  if (spans.length === 0) return null
  return (
    <Text>
      {spans.map((span, i) => {
        switch (span.type) {
          case 'bold':        return <Text key={i} bold>{span.text}</Text>
          case 'italic':      return <Text key={i} italic>{span.text}</Text>
          case 'bold_italic': return <Text key={i} bold italic>{span.text}</Text>
          case 'code':        return <Text key={i} color="cyan">{`\`${span.text}\``}</Text>
          default:            return <Text key={i}>{span.text}</Text>
        }
      })}
    </Text>
  )
}

// ── Block parser ───────────────────────────────────────────────────────────

type Block =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'code'; lang: string; lines: string[] }
  | { type: 'list'; items: string[]; ordered: boolean }
  | { type: 'rule' }
  | { type: 'paragraph'; lines: string[] }

function parseBlocks(md: string): Block[] {
  const lines = md.split('\n')
  const blocks: Block[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]

    // Fenced code block
    if (line.startsWith('```')) {
      const lang = line.slice(3).trim()
      const codeLines: string[] = []
      i++
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i])
        i++
      }
      i++ // skip closing ```
      blocks.push({ type: 'code', lang, lines: codeLines })
      continue
    }

    // Heading
    const hm = line.match(/^(#{1,3})\s+(.+)/)
    if (hm) {
      blocks.push({ type: 'heading', level: hm[1].length as 1 | 2 | 3, text: hm[2] })
      i++
      continue
    }

    // Horizontal rule
    if (/^[-*_]{3,}$/.test(line.trim())) {
      blocks.push({ type: 'rule' })
      i++
      continue
    }

    // List
    if (/^[-*+]\s/.test(line) || /^\d+\.\s/.test(line)) {
      const ordered = /^\d+\./.test(line)
      const items: string[] = []
      while (i < lines.length && (/^[-*+]\s/.test(lines[i]) || /^\d+\.\s/.test(lines[i]))) {
        items.push(lines[i].replace(/^[-*+]\s+/, '').replace(/^\d+\.\s+/, ''))
        i++
      }
      blocks.push({ type: 'list', items, ordered })
      continue
    }

    // Empty line
    if (line.trim() === '') { i++; continue }

    // Paragraph — collect until blank line or block-level element
    const paraLines: string[] = []
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].startsWith('#') &&
      !lines[i].startsWith('```') &&
      !/^[-*+]\s/.test(lines[i]) &&
      !/^\d+\.\s/.test(lines[i]) &&
      !/^[-*_]{3,}$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i])
      i++
    }
    if (paraLines.length > 0) blocks.push({ type: 'paragraph', lines: paraLines })
  }

  return blocks
}

// ── Component ──────────────────────────────────────────────────────────────

export function MarkdownText({ children }: { children: string }) {
  const blocks = parseBlocks(children)

  return (
    <Box flexDirection="column">
      {blocks.map((block, i) => {
        switch (block.type) {
          case 'heading':
            return (
              <Box key={i} marginBottom={1}>
                <Text
                  bold
                  underline={block.level === 1}
                  color={block.level === 1 ? 'white' : block.level === 2 ? 'cyan' : 'gray'}
                >
                  {block.text}
                </Text>
              </Box>
            )

          case 'code':
            return (
              <Box key={i} flexDirection="column" borderStyle="single" borderColor="gray" paddingX={1} marginY={1}>
                {block.lang !== '' && <Text color="gray" dimColor>{block.lang}</Text>}
                <Text color="cyan">{block.lines.join('\n')}</Text>
              </Box>
            )

          case 'list':
            return (
              <Box key={i} flexDirection="column" marginBottom={1}>
                {block.items.map((item, j) => (
                  <Box key={j}>
                    <Text color="cyan">{block.ordered ? `${j + 1}. ` : '• '}</Text>
                    <Box flexShrink={1}>
                      <InlineLine text={item} />
                    </Box>
                  </Box>
                ))}
              </Box>
            )

          case 'rule':
            return <Text key={i} color="gray" dimColor>{'─'.repeat(40)}</Text>

          case 'paragraph':
            return (
              <Box key={i} flexDirection="column" marginBottom={1}>
                {block.lines.map((line, j) => (
                  <InlineLine key={j} text={line} />
                ))}
              </Box>
            )
        }
      })}
    </Box>
  )
}
