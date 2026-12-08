#!/usr/bin/env bun
/**
 * knowledge-key.ts — mint, rotate or revoke a client's Lane A retrieval key.
 *
 *   NXFLO_GCP_PROJECT=your-gcp-project bun run scripts/knowledge-key.ts --client example-client --aws-profile your-aws-profile [--aws-region us-east-1]   # plan
 *   NXFLO_GCP_PROJECT=your-gcp-project bun run scripts/knowledge-key.ts --client example-client --aws-profile your-aws-profile --apply                     # mint / rotate
 *   NXFLO_GCP_PROJECT=your-gcp-project bun run scripts/knowledge-key.ts --client example-client --aws-profile your-aws-profile --revoke --apply            # revoke
 *
 * Mint/rotate, in this order (so a failure never strands the client):
 *   1. generate `nxk_` + 32 random bytes (hex);
 *   2. AWS Secrets Manager `lane-a/<client>/knowledge-api-key` in the given account/profile gets the
 *      plaintext (create or new version) — the ONLY place the plaintext lives;
 *   3. GCP Secret Manager `NXFLO_KNOWLEDGE_API_KEYS` (project $NXFLO_GCP_PROJECT) gets a new version of the JSON
 *      map {sha256(key): client} with this client's previous entries removed.
 *   If (2) fails, GCP is untouched and the old key stays valid. If (3) fails, the new plaintext opens
 *   nothing yet and the old key still works — re-run.
 * Revoke removes the client's hashes from the GCP map and schedules the AWS secret for deletion
 * (7-day recovery window). Either way the daemon picks up the new map on its next deploy
 * (the service binds NXFLO_KNOWLEDGE_API_KEYS:latest), and the client's forwarder
 * Lambda re-reads its secret on the next 401.
 * The key is never printed. Reads of existing state fail CLOSED on anything but not-found.
 */
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { hashKnowledgeKey, KNOWLEDGE_KEY_PREFIX } from '../src/core/knowledge/apiKeys.js'
import { VAULT_WORKSPACES } from '../src/core/knowledge/retrieval.js'

const GCP_PROJECT = process.env.NXFLO_GCP_PROJECT ?? ''
const GCP_SECRET = 'NXFLO_KNOWLEDGE_API_KEYS'

function arg(flag: string): string | null {
  const i = process.argv.indexOf(flag)
  return i > -1 ? (process.argv[i + 1] ?? null) : null
}
const client = arg('--client')?.trim().toLowerCase() ?? ''
const awsProfile = arg('--aws-profile') ?? ''
const awsRegion = arg('--aws-region') ?? 'us-east-1'
const apply = process.argv.includes('--apply')
const revoke = process.argv.includes('--revoke')
if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(client)) throw new Error('--client <slug> is required (lowercase slug)')
if (VAULT_WORKSPACES.has(client)) throw new Error(`--client ${client} is the founder workspace; its corpus is not issuable to a Lane A key`)
if (!awsProfile) throw new Error('--aws-profile <profile> is required (the account that holds the plaintext)')
if (!GCP_PROJECT) throw new Error('NXFLO_GCP_PROJECT is required (the GCP project that holds NXFLO_KNOWLEDGE_API_KEYS)')

interface Cmd { stdout: string; stderr: string; ok: boolean }
function run(bin: string, args: string[], input?: string): Cmd {
  try {
    return { stdout: execFileSync(bin, args, { input, stdio: ['pipe', 'pipe', 'pipe'] }).toString(), stderr: '', ok: true }
  } catch (err) {
    const e = err as { stdout?: Buffer; stderr?: Buffer }
    return { stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? String(err), ok: false }
  }
}
const gcloud = (args: string[], input?: string) => run('gcloud', [...args, '--project', GCP_PROJECT], input)
const aws = (args: string[], input?: string) => run('aws', ['--profile', awsProfile, '--region', awsRegion, ...args], input)
function mustBe(res: Cmd, what: string, notFoundPattern: RegExp): { found: boolean; out: string } {
  if (res.ok) return { found: true, out: res.stdout }
  if (notFoundPattern.test(res.stderr)) return { found: false, out: '' }
  throw new Error(`${what} failed (not a not-found): ${res.stderr.trim().split('\n').slice(-2).join(' ')}`)
}

// Existing state — fail closed on auth/config errors so a bad profile never masquerades as "new".
const gcpRead = mustBe(gcloud(['secrets', 'versions', 'access', 'latest', '--secret', GCP_SECRET]), 'reading GCP key map', /NOT_FOUND|not found|has no versions/i)
const current: Record<string, string> = gcpRead.found ? (JSON.parse(gcpRead.out || '{}') as Record<string, string>) : {}
const previous = Object.entries(current).filter(([, c]) => c === client).map(([h]) => h)
const awsName = `lane-a/${client}/knowledge-api-key`
const awsRead = mustBe(aws(['secretsmanager', 'describe-secret', '--secret-id', awsName]), 'describing AWS secret', /ResourceNotFoundException/)

console.log(`${apply ? 'APPLY' : 'PLAN'} — ${revoke ? 'REVOKE' : 'mint/rotate'} knowledge key for client "${client}"`)
console.log(`  GCP ${GCP_PROJECT}/${GCP_SECRET}: ${gcpRead.found ? `${Object.keys(current).length} entries` : 'secret missing (will create)'}; ${previous.length} existing entr${previous.length === 1 ? 'y' : 'ies'} for this client will be ${revoke ? 'removed' : 'replaced'}`)
let awsState: string
if (awsRead.found) awsState = revoke ? 'exists (will be scheduled for deletion, 7-day recovery)' : 'exists (new version)'
else awsState = revoke ? 'absent' : 'will be created'
console.log(`  AWS ${awsProfile}/${awsRegion} ${awsName}: ${awsState}`)
if (!revoke) console.log('  the plaintext is written only to that AWS secret; nothing is printed')
if (!apply) { console.log('\nnothing was written. re-run with --apply.'); process.exit(0) }

if (revoke) {
  const next: Record<string, string> = Object.fromEntries(Object.entries(current).filter(([h]) => !previous.includes(h)))
  if (gcpRead.found) {
    const r = gcloud(['secrets', 'versions', 'add', GCP_SECRET, '--data-file', '-'], JSON.stringify(next))
    if (!r.ok) throw new Error(`GCP write failed: ${r.stderr.trim()}`)
  }
  if (awsRead.found) {
    const r = aws(['secretsmanager', 'delete-secret', '--secret-id', awsName, '--recovery-window-in-days', '7'])
    if (!r.ok) throw new Error(`AWS delete failed: ${r.stderr.trim()}`)
  }
  console.log(`\n  revoked ${previous.length} hash(es) for ${client}. next: redeploy the daemon (it reloads the map).`)
  process.exit(0)
}

const key = `${KNOWLEDGE_KEY_PREFIX}${randomBytes(32).toString('hex')}`
const hash = hashKnowledgeKey(key)

// 1) plaintext → AWS first
const awsWrite = awsRead.found
  ? aws(['secretsmanager', 'put-secret-value', '--secret-id', awsName, '--secret-string', 'file:///dev/stdin'], key)
  : aws(['secretsmanager', 'create-secret', '--name', awsName, '--description', `nxflo Lane A retrieval key for ${client} (plaintext; hash lives in GCP ${GCP_SECRET})`, '--secret-string', 'file:///dev/stdin'], key)
if (!awsWrite.ok) throw new Error(`AWS write failed — GCP untouched, previous key still valid: ${awsWrite.stderr.trim()}`)

// 2) hash map → GCP (previous entries for this client dropped)
const next: Record<string, string> = Object.fromEntries(Object.entries(current).filter(([h]) => !previous.includes(h)))
next[hash] = client
if (!gcpRead.found) {
  const c = gcloud(['secrets', 'create', GCP_SECRET, '--replication-policy', 'automatic'])
  if (!c.ok && !/already exists/i.test(c.stderr)) throw new Error(`GCP secret create failed: ${c.stderr.trim()}`)
}
const g = gcloud(['secrets', 'versions', 'add', GCP_SECRET, '--data-file', '-'], JSON.stringify(next))
if (!g.ok) throw new Error(`GCP write failed — new plaintext is in AWS but unregistered (opens nothing); previous key still valid. Re-run. ${g.stderr.trim()}`)

console.log(`\n  written. hash prefix ${hash.slice(0, 8)}… → ${client}`)
console.log('  next: redeploy the daemon (it loads the new map). The client Lambda re-reads its secret on the first 401 after rotation.')
