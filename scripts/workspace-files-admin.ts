#!/usr/bin/env bun
/**
 * workspace-files-admin.ts — operator maintenance for the per-workspace file store (nxflo v3).
 *
 *   bun run scripts/workspace-files-admin.ts --client example-client usage
 *   bun run scripts/workspace-files-admin.ts --client example-client list [--dir site/src]
 *   bun run scripts/workspace-files-admin.ts --client example-client remove audiences [--apply]
 *   bun run scripts/workspace-files-admin.ts --client example-client wipe [--apply]
 *
 * Direct mode against prod Postgres through the Cloud SQL proxy (PGHOST/PGPORT/PGDATABASE/
 * PGUSER/PGPASSWORD env). Bytes are removed from the local import staging dir (NXFLO_HOME,
 * default ~/Downloads/nxflo-import-staging) AND from the mount bucket
 * (gs://$NXFLO_FILES_BUCKET/clients/<client>/files/<path>, or --bucket) with `gcloud storage rm`,
 * so the index, the staging copy and what Cloud Run sees stay in step. Plan by default; --apply
 * writes, and remove/wipe with --apply require the bucket.
 */
import { homedir } from 'os'
import { join, resolve } from 'path'

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name)
  return i >= 0 ? process.argv[i + 1] : undefined
}
const CLIENT = (flag('--client') ?? '').trim().toLowerCase()
const APPLY = process.argv.includes('--apply')
const BUCKET = flag('--bucket') ?? process.env.NXFLO_FILES_BUCKET
const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] ?? '').startsWith('--'))
const CMD = positional[0]
const ARG = positional[1]

if (!CLIENT || !CMD) {
  console.error('usage: --client <slug> [--bucket b] (usage | list [--dir d] | remove <path> [--apply] | wipe [--apply])')
  process.exit(2)
}
if (APPLY && (CMD === 'remove' || CMD === 'wipe') && !BUCKET) {
  console.error(`${CMD} --apply needs the file-store bucket: pass --bucket <name> or set NXFLO_FILES_BUCKET`)
  process.exit(2)
}
process.env.NXFLO_HOME = resolve((flag('--staging') ?? process.env.NXFLO_HOME ?? join(homedir(), 'Downloads', 'nxflo-import-staging')).replace(/^~/, homedir()))

async function gcloudRm(objectPath: string): Promise<void> {
  const target = `gs://${BUCKET}/clients/${CLIENT}/files/${objectPath}`.replace(/\/+$/, '')
  const proc = Bun.spawn(['gcloud', 'storage', 'rm', '--recursive', target], { stdout: 'inherit', stderr: 'inherit' })
  const code = await proc.exited
  if (code !== 0) console.warn(`  gcloud storage rm exited ${code} for ${target} (already gone?)`)
}

async function main() {
  const { isPostgresStorageEnabled } = await import('../src/core/storage/postgres/connection.js')
  if (!isPostgresStorageEnabled()) throw new Error('needs PGHOST+PGDATABASE+PGUSER+PGPASSWORD (Cloud SQL proxy)')
  const { createWorkspaceFileStore } = await import('../src/core/files/workspaceFileStore.js')
  const { listWorkspaceFileIndexInDb, pruneWorkspaceFilesInDb } = await import('../src/core/storage/postgres/workspaceFiles.js')
  const store = createWorkspaceFileStore()
  const actor = `admin:${process.env.USER ?? 'operator'}`

  if (CMD === 'usage') {
    const u = await store.usage(CLIENT)
    console.log(`${CLIENT}: ${(u.bytes / 1e6).toFixed(1)} MB of ${(u.quotaBytes / 1e9).toFixed(0)} GB`)
    return
  }
  if (CMD === 'list') {
    const dir = flag('--dir') ?? ''
    for (const e of await store.listDir(CLIENT, dir)) {
      console.log(`  ${e.kind === 'dir' ? 'd' : '-'} ${String(e.sizeBytes).padStart(10)}  v${e.version}  ${e.path}`)
    }
    return
  }
  if (CMD === 'remove') {
    if (!ARG) throw new Error('remove needs a path')
    const index = await listWorkspaceFileIndexInDb(CLIENT)
    const hit = index.filter((e) => e.path === ARG || e.path.startsWith(`${ARG}/`))
    const bytes = hit.reduce((n, e) => n + e.sizeBytes, 0)
    console.log(`${CLIENT}: remove "${ARG}" → ${hit.length} index rows, ${(bytes / 1e6).toFixed(1)} MB, plus the bucket prefix and the staging copy`)
    if (!APPLY) { console.log('  plan only; add --apply'); return }
    const r = await store.remove(CLIENT, ARG, actor)
    await gcloudRm(ARG)
    console.log(`  removed ${r.removed} index rows; bucket + staging cleared`)
    return
  }
  if (CMD === 'wipe') {
    const index = await listWorkspaceFileIndexInDb(CLIENT)
    console.log(`${CLIENT}: wipe → ${index.length} index rows, bucket prefix clients/${CLIENT}/files, staging copy`)
    if (!APPLY) { console.log('  plan only; add --apply'); return }
    const pruned = await pruneWorkspaceFilesInDb(CLIENT, [])
    const { rm } = await import('fs/promises')
    await rm(join(process.env.NXFLO_HOME as string, 'clients', CLIENT, 'files'), { recursive: true, force: true })
    await gcloudRm('')
    console.log(`  pruned ${pruned} index rows; bucket + staging cleared`)
    return
  }
  throw new Error(`unknown command ${CMD}`)
}

main().catch((err) => { console.error(err); process.exit(1) })
