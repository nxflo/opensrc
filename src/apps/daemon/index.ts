import { platform } from 'os'
import { writeFile, readFile, unlink } from 'fs/promises'
import { existsSync } from 'fs'
import net from 'net'
import { SOCKET_PATH, startServer, openSockets, serverInstance } from './server.js'
import { startWebServer, stopWebServer, WEB_PORT } from './webServer.js'
import { encode, decode } from './protocol.js'
import { listLiveSessions } from './sessions.js'
import { getInstanceId } from '../../core/coordination/instanceIdentity.js'
import { getSignalBus, isCoordinationActive, releaseLeasesOnShutdown } from '../../core/coordination/signalBus.js'
import { getMcpManager } from '../../core/mcp/manager.js'
import { registerMarkdownSkills } from '../../core/tools/index.js'
import { registerDefaultAgentHooks } from '../../core/agents/defaultHooks.js'
import { closePool } from '../../core/storage/postgres/connection.js'

// PID file in /tmp — avoids GCS FUSE special-file restrictions
const PID_PATH = process.env.NXFLO_PID_PATH ?? '/tmp/nxflo-daemon.pid'

// ── Entry point (called when run as a process) ─────────────────────────────

export async function main(): Promise<void> {
  // Register default agent lifecycle hooks (activity log, turn cost log,
  // session-review writer) before accepting traffic so the first chat turn's
  // events get captured.
  registerDefaultAgentHooks()

  // Load markdown skills before accepting traffic so the advertised tool schema
  // and registry are in sync on the first agent turn.
  try {
    const r = await registerMarkdownSkills()
    if (r.loaded.length > 0) {
      process.stdout.write(
        `[nxflo] registered ${r.loaded.length} markdown skills` +
          (r.overrode.length > 0 ? ` (overrode ${r.overrode.length} builtins: ${r.overrode.join(', ')})` : '') +
          '\n',
      )
    }
    for (const err of r.errors) {
      process.stderr.write(`[nxflo] skill load error [${err.file}]: ${err.reason}\n`)
    }
    for (const id of r.duplicates) {
      process.stderr.write(`[nxflo] duplicate skill_id in vault: ${id} (kept the first; fix the later file)\n`)
    }
  } catch (err) {
    console.error('[skills] failed to load markdown skills:', err)
  }

  await startServer()
  startWebServer()

  // Embedding-coverage visibility: unembedded memory files mean semantic search
  // silently degrades to keyword fallback. Non-fatal, PG-only.
  void (async () => {
    try {
      const { isPostgresStorageEnabled, countAllUnembeddedMemoryFiles } = await import('../../core/storage/postgresStorage.js')
      if (!isPostgresStorageEnabled()) return
      const n = await countAllUnembeddedMemoryFiles()
      if (n > 0) {
        process.stdout.write(`[nxflo] ${n} memory file(s) lack embeddings — run scripts/backfill-embeddings.ts\n`)
      }
    } catch {
      // health probe only — never block boot
    }
  })()

  // Connect MCP servers from ~/.nxflo/mcp.json
  const mcp = getMcpManager()
  mcp.loadAndConnect().then(() => {
    const servers = mcp.getConnectedServers()
    if (servers.length > 0) {
      process.stdout.write(`[nxflo] MCP servers connected: ${servers.join(', ')}\n`)
    }
  }).catch((err) => {
    console.error('[mcp] failed to load servers:', err)
  })

  process.stdout.write(`[nxflo] web UI → http://localhost:${WEB_PORT}\n`)
  await writeFile(PID_PATH, String(process.pid))

  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)

  // Keep process alive
  process.stdin.resume()
}

async function shutdown(): Promise<void> {
  // Stop accepting new connections
  serverInstance?.close()
  await stopWebServer()

  // Disconnect MCP servers
  await getMcpManager().disconnectAll()

  // Abort all in-flight agent turns
  const live = listLiveSessions()
  for (const session of live) {
    session.abortController.abort()
  }

  // Cross-instance drain (guardrail #1): proactively release this instance's
  // session leases so another instance can reclaim them immediately rather than
  // waiting out the lease TTL. The per-turn `finally` also releases on abort,
  // but that races the 5s drain timer; this makes the release explicit and is a
  // no-op when coordination is off. Best-effort — never blocks shutdown.
  if (isCoordinationActive()) {
    await releaseLeasesOnShutdown(
      getSignalBus(),
      live.map((s) => s.id),
      getInstanceId(),
    ).catch(() => {})
  }

  // Notify all connected clients
  const shutdownMsg = encode({ type: 'error', message: 'Daemon shutting down' })
  for (const socket of openSockets) {
    if (!socket.destroyed) socket.write(shutdownMsg)
  }

  // Give in-flight work up to 5 seconds to drain
  await new Promise<void>(resolve => setTimeout(resolve, 5_000))

  // Drain the Postgres pool so Cloud SQL connections are released cleanly
  // instead of being orphaned when the instance is SIGKILLed on scale-in.
  // Bounded so a wedged connection can never block process exit.
  await Promise.race([
    closePool().catch(() => {}),
    new Promise<void>(resolve => setTimeout(resolve, 2_000)),
  ])

  try { await unlink(PID_PATH) } catch { /* already gone */ }
  try { await unlink(SOCKET_PATH) } catch { /* already gone */ }
  process.exit(0)
}

// ── CLI helpers ────────────────────────────────────────────────────────────

export async function isDaemonRunning(): Promise<boolean> {
  if (!existsSync(PID_PATH) || !existsSync(SOCKET_PATH)) return false
  return new Promise((resolve) => {
    const socket = net.connect(SOCKET_PATH, () => {
      socket.write(encode({ type: 'ping' }))
    })
    socket.setTimeout(1000)
    let buf = ''
    socket.on('data', (d) => {
      buf += d.toString()
      const lines = buf.split('\n')
      for (const line of lines) {
        const msg = decode(line)
        if (msg?.type === 'pong') {
          socket.destroy()
          resolve(true)
          return
        }
      }
    })
    socket.on('timeout', () => { socket.destroy(); resolve(false) })
    socket.on('error', () => resolve(false))
  })
}

export async function stopDaemon(): Promise<void> {
  if (platform() === 'darwin' && typeof process.getuid === 'function') {
    const uid = process.getuid()
    const { execFile } = await import('child_process')
    await new Promise<void>((resolve) => {
      execFile('launchctl', ['bootout', `gui/${uid}/com.nxflo.daemon`], () => resolve())
    })
  }

  if (!existsSync(PID_PATH)) {
    try { await unlink(SOCKET_PATH) } catch { /* ok */ }
    return
  }

  const pidText = (await readFile(PID_PATH, 'utf-8')).trim()
  const pid = parseInt(pidText, 10)
  if (!Number.isFinite(pid) || pid <= 0) {
    try { await unlink(PID_PATH) } catch { /* ok */ }
    try { await unlink(SOCKET_PATH) } catch { /* ok */ }
    return
  }

  try {
    process.kill(pid, 'SIGTERM')
  } catch {
    // Process already gone — clean up files
    try { await unlink(PID_PATH) } catch { /* ok */ }
    try { await unlink(SOCKET_PATH) } catch { /* ok */ }
    return
  }

  const deadline = Date.now() + 8_000
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
      await new Promise(resolve => setTimeout(resolve, 100))
    } catch {
      break
    }
  }

  try {
    process.kill(pid, 0)
    process.kill(pid, 'SIGKILL')
  } catch {
    // already gone
  }

  try { await unlink(PID_PATH) } catch { /* ok */ }
  try { await unlink(SOCKET_PATH) } catch { /* ok */ }
}
