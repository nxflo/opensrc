import type { CSSProperties, ReactNode } from 'react'

interface BrandNameProps {
  value?: string | null
  fallback?: string
  className?: string
  style?: CSSProperties
}

export function isNxfloName(value?: string | null): boolean {
  const label = (value ?? '').trim().toLowerCase()
  return label === 'nxflo' || label === 'nxflo.ai' || label === 'nxflo.io'
}

export function brandDisplayText(value?: string | null, fallback = 'workspace'): string {
  const label = value?.trim() || fallback
  if (isNxfloName(label)) return label.toLowerCase()
  return label
}

function brandSuffix(value: string): string {
  const label = value.trim().toLowerCase()
  if (label === 'nxflo.ai') return '.ai'
  if (label === 'nxflo.io') return '.io'
  return ''
}

export function BrandName({ value, fallback = 'workspace', className, style }: BrandNameProps): ReactNode {
  const label = value?.trim() || fallback
  if (!isNxfloName(label)) return label

  const classes = ['brand-wordmark', className].filter(Boolean).join(' ')
  const suffix = brandSuffix(label)
  return (
    <>
      <span className={classes} style={style}>
        nxflo
      </span>
      {suffix}
    </>
  )
}
