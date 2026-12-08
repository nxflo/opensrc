import { writeFile } from 'fs/promises'
import type { MessageParam } from '@anthropic-ai/sdk/resources/messages.js'
import type { SessionMeta } from './storage.js'

function messageToMarkdown(msg: MessageParam): string {
  const role = msg.role === 'user' ? '**You**' : '**nxflo**'

  if (typeof msg.content === 'string') {
    return `### ${role}\n\n${msg.content}`
  }

  const parts: string[] = []
  for (const block of msg.content) {
    if (block.type === 'text') {
      parts.push(block.text)
    } else if (block.type === 'tool_use') {
      parts.push(`_[tool: ${block.name}]_`)
    } else if (block.type === 'tool_result') {
      const content = Array.isArray(block.content)
        ? block.content.filter(b => b.type === 'text').map(b => b.type === 'text' ? b.text : '').join('\n')
        : (block.content ?? '')
      parts.push(`_[tool result]_\n\n${content}`)
    }
  }

  return `### ${role}\n\n${parts.join('\n\n')}`
}

export async function exportSession(
  client: string,
  session: SessionMeta,
  messages: MessageParam[],
  outPath: string,
): Promise<void> {
  const date = new Date(session.createdAt).toLocaleString()
  const lines: string[] = [
    `# nxflo Session Export`,
    ``,
    `**Client:** ${client}`,
    `**Date:** ${date}`,
    `**Session ID:** ${session.id}`,
    `**Messages:** ${messages.length}`,
    ``,
    `---`,
    ``,
  ]

  for (const msg of messages) {
    lines.push(messageToMarkdown(msg))
    lines.push('')
  }

  await writeFile(outPath, lines.join('\n'), 'utf-8')
}
