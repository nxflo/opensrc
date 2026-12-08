import ReactMarkdown from 'react-markdown'
import rehypeSanitize from 'rehype-sanitize'
import remarkGfm from 'remark-gfm'
import type { Components } from 'react-markdown'
import React from 'react'

interface Props {
  children: string
  className?: string
}

function sanitizeUrl(url: string): string | null {
  const trimmed = url.trim()
  if (!trimmed) return null

  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./')) {
    return trimmed
  }

  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return /^(https?:\/\/|mailto:)/i.test(trimmed) ? trimmed : null
  }

  if (trimmed.startsWith('//')) return null

  return trimmed
}

const markdownComponents: Components = {
  a: (props) => {
    const { href, children } = props as React.AnchorHTMLAttributes<HTMLAnchorElement> & {
      href?: string
      children?: React.ReactNode
    }
    const safeHref = href ? sanitizeUrl(href) : null
    if (!safeHref) {
      return <span>{children}</span>
    }
    return <a href={safeHref}>{children}</a>
  },
  img: (props) => {
    const { alt } = props as React.ImgHTMLAttributes<HTMLImageElement>
    return <span>{alt ? `![${alt}]` : ''}</span>
  },
}

export function Markdown({ children, className }: Props) {
  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        components={markdownComponents}
      >
        {children}
      </ReactMarkdown>
    </div>
  )
}
