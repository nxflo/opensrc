import { execFile, spawn } from 'child_process'
import { join } from 'path'
import { homedir, platform } from 'os'
import { writeFile, mkdir, readFile, rename, unlink } from 'fs/promises'
import { fileURLToPath } from 'url'
import { getNxfloHomeDir, PATH_ENV_VARS } from '../../shared/config/paths.js'
import { isDaemonRunning } from './index.js'

const LAUNCH_AGENTS_DIR = join(homedir(), 'Library', 'LaunchAgents')
const PLIST_PATH = join(LAUNCH_AGENTS_DIR, 'com.nxflo.daemon.plist')

// Path to the daemon entry script — .ts in dev mode, .js in built mode
const _ext = import.meta.url.endsWith('.ts') ? '.ts' : '.js'
const DAEMON_SCRIPT = fileURLToPath(new URL(`./run${_ext}`, import.meta.url))

export async function spawnDaemon(opts: { installLaunchAgent?: boolean } = {}): Promise<void> {
  if (platform() === 'darwin' && opts.installLaunchAgent !== false) {
    // On macOS, let launchd own daemon lifetime to avoid split-brain processes.
    await installLaunchAgent()
    const stable = await waitForDaemon(5_000)
    if (!stable) {
      throw new Error('Daemon did not start via LaunchAgent.')
    }
    return
  }

  // Fork detached so it outlives the CLI process
  const child = spawn(process.execPath, [DAEMON_SCRIPT], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env },
  })
  child.unref()

  // Wait for daemon IPC socket to come up.
  const started = await waitForDaemon(3_000)
  if (!started) {
    throw new Error('Daemon failed to start.')
  }
}

export async function installLaunchAgent(): Promise<void> {
  await mkdir(LAUNCH_AGENTS_DIR, { recursive: true })

  const existing = await readFile(PLIST_PATH, 'utf8').catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null
    throw error
  })

  // A hand-maintained plist can carry an EnvironmentVariables dict with secrets
  // (e.g. NXFLO_OAUTH_STATE_SECRET) that exist nowhere else on this machine.
  // Regeneration must never strip it — so it is preserved verbatim into the new
  // plist instead of refused (the old refuse-or-force guard broke every routine
  // `nxflo daemon start` on machines with a customized plist, and its force
  // hatch destroyed the very secrets it was protecting).
  const preservedEnv = existing === null ? null : extractEnvironmentVariablesBlock(existing)
  const plist = buildPlist(DAEMON_SCRIPT, preservedEnv)

  if (existing !== plist) {
    // Stage + lint BEFORE touching the live job: bootout runs below, and a
    // malformed plist written after it would leave the machine with no daemon.
    const staged = `${PLIST_PATH}.staged`
    await writeFile(staged, plist)
    await assertValidPlist(staged)
    await rename(staged, PLIST_PATH)
  }

  // Force-reload so path changes in ProgramArguments are applied immediately.
  // `launchctl load -w` can leave an already-loaded job running stale config.
  const uid = typeof process.getuid === 'function' ? process.getuid() : null
  const domain = uid !== null ? `gui/${uid}` : null
  const label = 'com.nxflo.daemon'

  if (domain) {
    await runLaunchctl(['bootout', `${domain}/${label}`], { allowFailure: true })
    await runLaunchctl(['bootstrap', domain, PLIST_PATH])
    await runLaunchctl(['enable', `${domain}/${label}`])
    await runLaunchctl(['kickstart', '-k', `${domain}/${label}`])
  } else {
    // Fallback for environments without a GUI user domain.
    await runLaunchctl(['load', '-w', PLIST_PATH])
  }
}

function runLaunchctl(args: string[], opts: { allowFailure?: boolean } = {}): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    execFile('launchctl', args, (error) => {
      if (error && !opts.allowFailure) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

/** `plutil -lint` gate — throws (and removes the staged file) on malformed XML,
 *  so an unescapable path or template bug can never reach launchd. */
async function assertValidPlist(path: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    execFile('plutil', ['-lint', path], (error, _stdout, stderr) => {
      if (error) reject(new Error(`Generated plist failed plutil -lint: ${String(stderr || error.message).slice(0, 300)}`))
      else resolve()
    })
  }).catch(async (err: unknown) => {
    await unlink(path).catch(() => { /* best effort */ })
    throw err
  })
}

/**
 * The existing plist's EnvironmentVariables block, verbatim (indentation and
 * all), or null when it has none. Env dicts contain only <string> values, so
 * the first </dict> after the key closes the block.
 */
export function extractEnvironmentVariablesBlock(plist: string): string | null {
  const keyIdx = plist.indexOf('<key>EnvironmentVariables</key>')
  if (keyIdx === -1) return null
  const dictOpen = plist.indexOf('<dict>', keyIdx)
  const dictClose = plist.indexOf('</dict>', dictOpen)
  if (dictOpen === -1 || dictClose === -1) return null
  const lineStart = plist.lastIndexOf('\n', keyIdx) + 1
  const blockEnd = dictClose + '</dict>'.length
  const newlineAfter = plist.indexOf('\n', blockEnd)
  return plist.slice(lineStart, newlineAfter === -1 ? blockEnd : newlineAfter + 1)
}

/** Plist values are XML text nodes — &, <, > in a path would corrupt the file. */
function escapePlistString(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * EnvironmentVariables block for the plist. Without it the launchd-spawned daemon
 * never inherits path env set at install time, so its log paths (resolved via
 * getNxfloHomeDir() below) and its data roots would split. Iterates PATH_ENV_VARS
 * from paths.ts — the canonical list of vars the resolvers read — so a new
 * path-affecting var can never be added there without propagating here.
 * When none are set, returns '' so the plist output is unchanged.
 */
function buildEnvironmentVariablesBlock(): string {
  const entries: Array<[string, string]> = []
  for (const key of PATH_ENV_VARS) {
    const value = process.env[key]?.trim()
    if (value) entries.push([key, value])
  }
  if (entries.length === 0) return ''
  const pairs = entries
    .map(([key, value]) => `    <key>${key}</key>\n    <string>${escapePlistString(value)}</string>`)
    .join('\n')
  return `  <key>EnvironmentVariables</key>\n  <dict>\n${pairs}\n  </dict>\n`
}

function buildPlist(scriptPath: string, preservedEnvBlock: string | null = null): string {
  const envBlock = preservedEnvBlock ?? buildEnvironmentVariablesBlock()
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.nxflo.daemon</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapePlistString(process.execPath)}</string>
    <string>${escapePlistString(scriptPath)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapePlistString(join(getNxfloHomeDir(), 'daemon.log'))}</string>
  <key>StandardErrorPath</key>
  <string>${escapePlistString(join(getNxfloHomeDir(), 'daemon.log'))}</string>
  <key>WorkingDirectory</key>
  <string>${escapePlistString(homedir())}</string>
${envBlock}</dict>
</plist>
`
}

function sleep(ms: number): Promise<void> {
  return new Promise(r => setTimeout(r, ms))
}

async function waitForDaemon(timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await isDaemonRunning()) return true
    await sleep(100)
  }
  return false
}
