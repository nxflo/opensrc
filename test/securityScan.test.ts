import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'

// scripts/security-scan.sh is the check CI runs for committed credentials. It
// has to find one when one is there, on a machine with nothing but git.

const SCRIPT = join(import.meta.dir, '..', 'scripts', 'security-scan.sh')

// Put together at run time so this file does not hold anything that looks like a credential.
const STRIPE_LIKE_KEY = ['sk', 'live', 'A1b2C3d4E5f6G7h8I9j0'].join('_')
const PEM_HEADER = `${'-'.repeat(5)}BEGIN RSA PRIVATE KEY${'-'.repeat(5)}`

let root = ''

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'nxflo-security-scan-'))
})

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true })
})

/** A throwaway repository holding the scan script and the given files, and the scan's result on it. */
async function scan(name: string, files: Record<string, string>): Promise<{ exitCode: number; output: string }> {
  const repo = join(root, name)
  await mkdir(join(repo, 'scripts'), { recursive: true })
  await copyFile(SCRIPT, join(repo, 'scripts', 'security-scan.sh'))
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(repo, path, '..'), { recursive: true })
    await writeFile(join(repo, path), content)
  }
  const init = Bun.spawnSync(['git', 'init', '-q', repo])
  expect(init.exitCode).toBe(0)
  const run = Bun.spawnSync(['bash', join(repo, 'scripts', 'security-scan.sh')], { stdout: 'pipe', stderr: 'pipe' })
  return { exitCode: run.exitCode, output: `${run.stdout.toString()}${run.stderr.toString()}` }
}

describe('scripts/security-scan.sh', () => {
  test('passes a repository with no credential in it', async () => {
    const result = await scan('clean', { 'src/apps/web/app.ts': 'export const greeting = "hello"\n' })

    expect(result.output).toContain('Security scan passed.')
    expect(result.exitCode).toBe(0)
  })

  test('fails on a live payment key in a file that is not committed yet', async () => {
    const result = await scan('payment-key', { 'config/settings.ts': `export const key = '${STRIPE_LIKE_KEY}'\n` })

    expect(result.output).toContain('[fail] Stripe live secret key committed')
    expect(result.output).toContain('config/settings.ts')
    expect(result.exitCode).toBe(1)
  })

  test('fails on private key material', async () => {
    const result = await scan('private-key', { 'deploy/id_rsa': `${PEM_HEADER}\nMIIB\n` })

    expect(result.output).toContain('[fail] Private key material committed')
    expect(result.exitCode).toBe(1)
  })

  test('fails on a token carried in a query string in app source', async () => {
    const result = await scan('query-token', { 'src/apps/web/link.ts': 'export const link = `/login?token=${value}`\n' })

    expect(result.output).toContain('[fail] Query-token transport present in app source')
    expect(result.exitCode).toBe(1)
  })
})
