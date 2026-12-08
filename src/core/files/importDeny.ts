/**
 * Paths the bulk paths into the workspace file store refuse outright.
 *
 * The exclude flag on the importer is an operator convenience; this list is the
 * guard that holds when the flag is mistyped, dropped by shell expansion, or
 * forgotten. It targets the shapes customer-PII exports take in client repos
 * (ad-platform audience uploads), not general data files. Applied by
 * scripts/import-client-files.ts and by the store's reindex(); per-file uploads
 * through the UI are deliberate, audited actions and are not filtered here.
 *
 * Directory rules are deny-first substring patterns, not exact names: `meta-audiences/`,
 * `client_audiences/`, `Audiences2024/` and `audience_lists/` hold the same exports as
 * `audiences/`. Everything under a matching directory is refused, code included; a code
 * directory that happens to be named `audience-*` must be renamed to import, which is the
 * cheaper mistake.
 */

// Any path segment (directory) matching one of these refuses the whole subtree.
const DENIED_SEGMENT_PATTERNS = [
  /audiences?/i,
  /customer[-_ ]?match/i,
  /lookalike/i,
  /(^|[-_ ])(leads?|contacts?|customers?|subscribers?)[-_ ]?(exports?|dumps?)([-_ ]|$)/i,
]

// Basename rules skip CODE, NOTES and BUNDLES only. Code and notes that mention audiences
// (an audience-exporter Lambda, a build-custom-audiences.py script, a markdown note) are part
// of the client's work and stay importable. Everything else — spreadsheets, CSV/JSON, SQLite,
// Numbers/OpenDocument, macro workbooks, dumps, files with no extension — is treated as data,
// so an export cannot slip through by being saved in a format the list forgot (review 2026-09-08).
const NON_DATA_EXTENSIONS = new Set([
  // source
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'php', 'sh', 'bash', 'zsh', 'ps1',
  // markup, styles, config
  'md', 'mdx', 'html', 'htm', 'css', 'scss', 'sass', 'less', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'xml', 'svg', 'astro', 'vue',
  // build bundles / archives (a deploy artefact, not an export)
  'zip', 'tar', 'gz', 'tgz', 'jar',
  // images, fonts, media
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'woff', 'woff2', 'ttf', 'otf', 'mp3', 'mp4', 'webm', 'pdf',
])

const DENIED_BASENAMES = [
  /customer[-_ ]?match/i,
  /custom[-_ ]?audience/i,
  /audience[-_ ]?(export|upload|list|seed)/i,
  /lookalike[-_ ]?seed/i,
  /(^|[-_ ])(leads?|contacts?|customers?|subscribers?)[-_ ]?(export|dump|list)$/i,
]

function extensionOf(base: string): string {
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot + 1).toLowerCase()
}

export interface ImportDenyVerdict {
  denied: boolean
  reason?: string
}

/** Returns why a repo-relative path is refused by the bulk import paths, or denied:false. */
export function importDenyVerdict(relPath: string): ImportDenyVerdict {
  const segments = relPath.split('/').filter(Boolean)
  if (segments.length === 0) return { denied: false }
  const base = segments[segments.length - 1]
  for (const segment of segments.slice(0, -1)) {
    for (const pattern of DENIED_SEGMENT_PATTERNS) {
      if (pattern.test(segment)) {
        return { denied: true, reason: `directory "${segment}" holds audience/customer exports (${pattern})` }
      }
    }
  }
  const ext = extensionOf(base)
  if (NON_DATA_EXTENSIONS.has(ext)) return { denied: false }
  const stem = ext ? base.slice(0, base.length - ext.length - 1) : base
  for (const pattern of DENIED_BASENAMES) {
    if (pattern.test(stem)) return { denied: true, reason: `data file name matches ${pattern}` }
  }
  return { denied: false }
}

export function isDeniedImportPath(relPath: string): boolean {
  return importDenyVerdict(relPath).denied
}
