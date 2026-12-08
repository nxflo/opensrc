#!/usr/bin/env bun
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

type Metafile = {
  inputs?: Record<string, { bytes?: number }>
}

const repoRoot = process.cwd()
const outdir = await mkdtemp(join(tmpdir(), 'nxflo-web-bundle-'))
const failures: string[] = []
const MAX_INITIAL_MAIN_BYTES = 350 * 1024

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(2)} MB`
  return `${(bytes / 1024).toFixed(1)} KB`
}

async function runBuild() {
  const proc = Bun.spawn(
    [
      'bun',
      'build',
      'src/apps/web/main.tsx',
      '--outdir',
      outdir,
      '--target',
      'browser',
      '--production',
      '--splitting',
      '--format=esm',
      `--metafile=${join(outdir, 'meta.json')}`,
    ],
    {
      cwd: repoRoot,
      stdout: 'inherit',
      stderr: 'inherit',
    },
  )

  const code = await proc.exited
  if (code !== 0) throw new Error(`bun build failed with exit code ${code}`)
}

async function readMetafile(): Promise<Metafile> {
  return JSON.parse(await readFile(join(outdir, 'meta.json'), 'utf8')) as Metafile
}

function failWhenInputMatches(inputs: string[], pattern: RegExp, label: string) {
  if (!inputs.some(input => pattern.test(input))) return
  failures.push(label)
}

async function auditDockerfileWebBuild() {
  const dockerfile = await readFile(join(repoRoot, 'Dockerfile'), 'utf8')
  const webBuildLines = dockerfile.split(/\r?\n/).filter(line => line.includes('bun build src/apps/web/main.tsx'))
  for (const line of webBuildLines) {
    if (line.includes('--splitting') && line.includes('--format=esm')) continue
    failures.push('Dockerfile web build is missing production code-splitting flags')
  }
}

function printTopInputs(inputs: Record<string, { bytes?: number }>) {
  const topInputs = Object.entries(inputs)
    .map(([path, input]) => ({ path, bytes: input.bytes ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 20)

  console.log('Top web bundle inputs:')
  for (const input of topInputs) console.log(`- ${formatBytes(input.bytes).padStart(9)}  ${input.path}`)
}

try {
  await runBuild()

  const [{ size }, metafile] = await Promise.all([stat(join(outdir, 'main.js')), readMetafile()])
  const inputs = metafile.inputs ?? {}
  const inputPaths = Object.keys(inputs)

  console.log(`main.js: ${formatBytes(size)} (${size.toLocaleString()} bytes)`)
  printTopInputs(inputs)
  await auditDockerfileWebBuild()

  if (size > MAX_INITIAL_MAIN_BYTES) {
    failures.push(`main.js exceeds ${formatBytes(MAX_INITIAL_MAIN_BYTES)} initial bundle budget`)
  }

  failWhenInputMatches(
    inputPaths,
    /(?:^|\/)node_modules\/simple-icons\/index\.mjs$/,
    'web bundle still imports the simple-icons barrel',
  )
  failWhenInputMatches(inputPaths, /react-jsx-dev-runtime|react(?:-dom)?\.development/, 'web bundle includes React dev runtime')

  if (failures.length > 0) {
    console.error('web bundle audit failed:')
    for (const failure of failures) console.error(`- ${failure}`)
    process.exit(1)
  }

  console.log('web bundle audit passed')
} finally {
  await rm(outdir, { recursive: true, force: true })
}
