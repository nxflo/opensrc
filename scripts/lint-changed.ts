#!/usr/bin/env bun
import { existsSync } from 'fs'

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.jsonc'])
const EXCLUDED_PREFIXES = [
  '.claude/',
  'briefs/',
  'dist/',
  'node_modules/',
  'output/',
  'playwright-report/',
  'prototypes/',
  'test-results/',
  'tmp/',
]

function runGit(args: string[]): string[] {
  const result = Bun.spawnSync(['git', ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (result.exitCode !== 0) {
    const stderr = new TextDecoder().decode(result.stderr).trim()
    throw new Error(stderr || `git ${args.join(' ')} failed`)
  }
  const stdout = new TextDecoder().decode(result.stdout)
  return stdout.split(/\r?\n/).map(line => line.trim()).filter(Boolean)
}

function extensionOf(file: string): string {
  const index = file.lastIndexOf('.')
  return index >= 0 ? file.slice(index) : ''
}

function shouldLint(file: string): boolean {
  if (!CODE_EXTENSIONS.has(extensionOf(file))) return false
  if (EXCLUDED_PREFIXES.some(prefix => file.startsWith(prefix))) return false
  return existsSync(file)
}

function changedCodeFiles(): string[] {
  const changed = runGit(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD', '--'])
  const untracked = runGit(['ls-files', '--others', '--exclude-standard'])
  return [...new Set([...changed, ...untracked].filter(shouldLint))].sort()
}

async function main() {
  const fix = process.argv.includes('--fix')
  const files = changedCodeFiles()
  if (files.length === 0) {
    console.log('No changed code files to lint.')
    return
  }

  console.log(`Linting ${files.length} changed code file${files.length === 1 ? '' : 's'}:`)
  for (const file of files) console.log(`- ${file}`)

  const args = [
    'lint',
    '--diagnostic-level=error',
    ...(fix ? ['--write'] : []),
    ...files,
  ]
  const proc = Bun.spawn(['biome', ...args], {
    stdout: 'inherit',
    stderr: 'inherit',
  })
  const code = await proc.exited
  if (code !== 0) process.exit(code)
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
})
