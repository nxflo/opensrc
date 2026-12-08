import { access, readFile, readdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const webDir = join(repoRoot, 'dist', 'web')
const failures: string[] = []

async function readRequired(fileName: string): Promise<string> {
  const filePath = join(webDir, fileName)

  try {
    return await readFile(filePath, 'utf8')
  } catch {
    failures.push(`missing dist/web/${fileName}`)
    return ''
  }
}

async function requireFile(fileName: string) {
  const filePath = join(webDir, fileName)

  try {
    await access(filePath)
  } catch {
    failures.push(`missing dist/web/${fileName}`)
  }
}

async function listBuiltJsFiles(): Promise<string[]> {
  try {
    const files = await readdir(webDir)
    return files.filter(fileName => fileName.endsWith('.js')).sort()
  } catch {
    failures.push('missing dist/web directory')
    return []
  }
}

function requireIncludes(source: string, needle: string, label: string) {
  if (source.includes(needle)) return
  failures.push(`${label} does not reference ${needle}`)
}

function requirePattern(source: string, pattern: RegExp, label: string) {
  if (pattern.test(source)) return
  failures.push(label)
}

function forbidPattern(source: string, pattern: RegExp, label: string) {
  if (!pattern.test(source)) return
  failures.push(label)
}

type DevRuntimeCheck = { pattern: RegExp; describe: (chunk: string) => string }

const devRuntimeChecks: DevRuntimeCheck[] = [
  {
    pattern: /[A-Za-z_$][\w$]*\.jsxDEV\(|\bjsxDEV\(/,
    describe: chunk => `dist/web/${chunk} contains jsxDEV development transforms`,
  },
  {
    pattern: /react-jsx-dev-runtime/,
    describe: chunk => `dist/web/${chunk} references react-jsx-dev-runtime`,
  },
  {
    pattern: /react(?:-dom)?\.development/,
    describe: chunk => `dist/web/${chunk} references development React packages`,
  },
]

const [indexHtml, jsFiles] = await Promise.all([
  readRequired('index.html'),
  listBuiltJsFiles(),
  requireFile('main.css'),
  requireFile('tailwind.css'),
])

if (!jsFiles.includes('main.js')) failures.push('missing dist/web/main.js')

const jsChunks = await Promise.all(
  jsFiles.map(async fileName => ({ fileName, source: await readRequired(fileName) })),
)

requireIncludes(indexHtml, '/main.js', 'dist/web/index.html')
requireIncludes(indexHtml, '/main.css', 'dist/web/index.html')
requireIncludes(indexHtml, '/tailwind.css', 'dist/web/index.html')
requirePattern(
  indexHtml,
  /html\s*\{[\s\S]*?background:\s*var\(--nxflo-cosmic-bg\)/i,
  'dist/web/index.html must paint the initial html element with the app gradient',
)

forbidPattern(indexHtml, /html\s*\{[\s\S]*?background:\s*#050507\s*;/i, 'dist/web/index.html still paints the initial html element black')

for (const { fileName, source } of jsChunks) {
  for (const { pattern, describe } of devRuntimeChecks) {
    if (pattern.test(source)) failures.push(describe(fileName))
  }
}

if (failures.length > 0) {
  console.error('production web verification failed:')
  for (const failure of failures) console.error(`- ${failure}`)
  process.exit(1)
}

console.log('production web verification passed')
