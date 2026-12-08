#!/usr/bin/env bun
import { Command } from '@commander-js/extra-typings'
import chalk from 'chalk'
import { listClients, ensureClientExists, getMemoryDir } from '../../core/memory/clientMemory.js'
import { listSessions, loadSessionMessages, loadSessionCost } from '../../core/session/storage.js'
import { readdir, readFile, stat } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { spawnSync } from 'child_process'
import { saveApiKey, getApiKey, getStoredApiKey } from '../../shared/config/index.js'
import { exportSession } from '../../core/session/export.js'
import { isDaemonRunning, stopDaemon } from '../daemon/index.js'
import { spawnDaemon } from '../daemon/spawn.js'
import { render } from 'ink'
import React from 'react'
import { App } from '../ui/App.js'

const program = new Command()
  .name('nxflo')
  .description('AI-powered marketing agent platform')
  .version('0.1.0')

// nxflo auth sk-ant-...
program
  .command('auth')
  .description('Save your Anthropic API key so you never have to pass --key again')
  .argument('[key]', 'Anthropic API key (sk-ant-...)')
  .option('--show', 'Show currently saved key (masked)')
  .option('--clear', 'Remove saved key')
  .action(async (key, opts) => {
    if (opts.show) {
      const stored = await getStoredApiKey()
      if (!stored) {
        console.log(chalk.dim('No key saved. Run: nxflo auth <key>'))
      } else {
        const masked = stored.slice(0, 10) + '...' + stored.slice(-4)
        console.log(chalk.cyan(`Saved key: ${masked}`))
        if (process.env.ANTHROPIC_API_KEY) {
          console.log(chalk.dim('(ANTHROPIC_API_KEY env var takes precedence)'))
        }
      }
      return
    }

    if (opts.clear) {
      await saveApiKey('')
      console.log(chalk.green('Saved key cleared.'))
      return
    }

    if (!key) {
      console.error(chalk.red('Usage: nxflo auth <key>  or  nxflo auth --show'))
      process.exit(1)
    }

    if (!key.startsWith('sk-ant-')) {
      console.error(chalk.red('Key should start with sk-ant-'))
      process.exit(1)
    }

    await saveApiKey(key)
    console.log(chalk.green('API key saved to ~/.nxflo/config.json'))
  })

// nxflo chat acme "launch Q2 campaign"
program
  .command('chat')
  .description('Start a chat session for a client')
  .argument('<client>', 'Client name (e.g. acme, globex)')
  .argument('[prompt]', 'Optional initial prompt')
  .option('-r, --resume [id]', 'Resume last session, or pass a session ID prefix to resume a specific one')
  .option('-k, --key <key>', 'Anthropic API key (overrides saved key and env var)')
  .option('--coordinator', 'Enable multi-agent coordinator mode')
  .option('--model <model>', 'Model to use (also: NXFLO_MODEL env var)')
  .action(async (client, prompt, opts) => {
    const apiKey = opts.key ?? await getApiKey()
    if (!apiKey) {
      console.error(chalk.red('No API key. Run: nxflo auth <key>  or set ANTHROPIC_API_KEY'))
      process.exit(1)
    }

    await ensureClientExists(client)

    // Auto-start daemon if not running
    if (!await isDaemonRunning()) {
      process.stdout.write(chalk.dim('Starting daemon...\n'))
      await spawnDaemon({ installLaunchAgent: false })
    }

    let resumeSessionId: string | undefined
    if (opts.resume) {
      const sessions = await listSessions(client)
      if (typeof opts.resume === 'string') {
        const match = sessions.find(s => s.id.startsWith(opts.resume as string))
        if (!match) {
          console.error(chalk.red(`No session matching "${opts.resume}"`))
          process.exit(1)
        }
        resumeSessionId = match.id
      } else {
        resumeSessionId = sessions[0]?.id
      }
    }

    const model = opts.model ?? process.env.NXFLO_MODEL

    render(React.createElement(App, {
      client,
      apiKey,
      initialPrompt: prompt,
      resumeSessionId,
      coordinator: opts.coordinator ?? false,
      model,
    }))
  })

// nxflo client add acme
program
  .command('client')
  .description('Manage clients')
  .addCommand(
    new Command('add')
      .argument('<name>', 'Client name')
      .description('Add a new client')
      .action(async (name) => {
        await ensureClientExists(name)
        console.log(chalk.green(`Client "${name}" created.`))
      })
  )
  .addCommand(
    new Command('list')
      .description('List all clients')
      .action(async () => {
        const clients = await listClients()
        if (clients.length === 0) {
          console.log(chalk.dim('No clients yet. Run: nxflo client add <name>'))
          return
        }
        for (const c of clients) {
          console.log(chalk.cyan(`  ${c}`))
        }
      })
  )

// nxflo sessions acme
program
  .command('sessions')
  .description('List past sessions for a client')
  .argument('<client>', 'Client name')
  .action(async (client) => {
    const sessions = await listSessions(client)
    if (sessions.length === 0) {
      console.log(chalk.dim(`No sessions for "${client}" yet.`))
      return
    }
    for (const s of sessions) {
      const date = new Date(s.createdAt).toLocaleString()
      console.log(`  ${chalk.cyan(s.id.slice(0, 8))}  ${chalk.dim(date)}  ${s.lastPrompt ?? ''}`)
    }
  })

// nxflo export acme [session-id-prefix]
program
  .command('export')
  .description('Export a session to a markdown file')
  .argument('<client>', 'Client name')
  .argument('[id]', 'Session ID prefix (defaults to most recent)')
  .option('-o, --out <path>', 'Output file path (defaults to ./nxflo-export-<id>.md)')
  .action(async (client, id, opts) => {
    const sessions = await listSessions(client)
    if (sessions.length === 0) {
      console.log(chalk.dim(`No sessions for "${client}" yet.`))
      return
    }

    let session = sessions[0]
    if (id) {
      const match = sessions.find(s => s.id.startsWith(id))
      if (!match) {
        console.error(chalk.red(`No session matching "${id}"`))
        process.exit(1)
      }
      session = match
    }

    const messages = await loadSessionMessages(session.id)
    const outPath = opts.out ?? `./nxflo-export-${session.id.slice(0, 8)}.md`
    await exportSession(client, session, messages, outPath)
    console.log(chalk.green(`Exported to ${outPath}`))
  })

// nxflo daemon start|stop|status
program
  .command('daemon')
  .description('Manage the nxflo background daemon')
  .addCommand(
    new Command('start')
      .description('Start the daemon (also installs LaunchAgent on macOS)')
      .option('--no-launchagent', 'Skip LaunchAgent install')
      .action(async (opts) => {
        if (await isDaemonRunning()) {
          console.log(chalk.green('Daemon is already running.'))
          return
        }
        await spawnDaemon({ installLaunchAgent: opts.launchagent })
        console.log(chalk.green('Daemon started.'))
      })
  )
  .addCommand(
    new Command('stop')
      .description('Stop the running daemon')
      .action(async () => {
        if (!await isDaemonRunning()) {
          console.log(chalk.dim('Daemon is not running.'))
          return
        }
        await stopDaemon()
        console.log(chalk.green('Daemon stopped.'))
      })
  )
  .addCommand(
    new Command('status')
      .description('Check if the daemon is running')
      .action(async () => {
        const running = await isDaemonRunning()
        if (running) {
          console.log(chalk.green('● running'))
        } else {
          console.log(chalk.dim('○ stopped'))
        }
      })
  )
  .addCommand(
    new Command('install')
      .description('Install macOS LaunchAgent so daemon starts on login')
      .action(async () => {
        const { installLaunchAgent } = await import('../daemon/spawn.js')
        await installLaunchAgent()
        console.log(chalk.green('LaunchAgent installed — daemon will start on every login.'))
      })
  )

// nxflo memory list|show|edit <client> [file]
program
  .command('memory')
  .description('View and manage client memory files')
  .addCommand(
    new Command('list')
      .argument('<client>', 'Client name')
      .description('List all memory files for a client')
      .action(async (client) => {
        const memDir = getMemoryDir(client)
        if (!existsSync(memDir)) {
          console.log(chalk.dim(`No memory for "${client}" yet.`))
          return
        }
        const files = await readdir(memDir)
        for (const file of files.filter(f => f.endsWith('.md'))) {
          const { size } = await stat(join(memDir, file))
          const kb = (size / 1024).toFixed(1)
          console.log(`  ${chalk.cyan(file)}  ${chalk.dim(`${kb}KB`)}`)
        }
      })
  )
  .addCommand(
    new Command('show')
      .argument('<client>', 'Client name')
      .argument('[file]', 'Memory file (default: MEMORY.md)')
      .description('Print the contents of a memory file')
      .action(async (client, file) => {
        const memDir = getMemoryDir(client)
        const filePath = join(memDir, file ?? 'MEMORY.md')
        if (!filePath.startsWith(memDir + '/') && filePath !== memDir) {
          console.error(chalk.red('Invalid file path'))
          process.exit(1)
        }
        if (!existsSync(filePath)) {
          console.error(chalk.red(`File not found: ${filePath}`))
          process.exit(1)
        }
        console.log(await readFile(filePath, 'utf-8'))
      })
  )
  .addCommand(
    new Command('edit')
      .argument('<client>', 'Client name')
      .argument('<file>', 'Memory file to edit')
      .description('Open a memory file in $EDITOR')
      .action(async (client, file) => {
        const memDir = getMemoryDir(client)
        const filePath = join(memDir, file)
        if (!filePath.startsWith(memDir + '/') && filePath !== memDir) {
          console.error(chalk.red('Invalid file path'))
          process.exit(1)
        }
        const editor = process.env.EDITOR ?? 'vi'
        spawnSync(editor, [filePath], { stdio: 'inherit' })
      })
  )

// nxflo cost <client>
program
  .command('cost')
  .description('Show session costs for a client')
  .argument('<client>', 'Client name')
  .option('--session <id>', 'Show cost for a specific session ID prefix')
  .action(async (client, opts) => {
    const sessions = await listSessions(client)
    if (sessions.length === 0) {
      console.log(chalk.dim(`No sessions for "${client}" yet.`))
      return
    }

    if (opts.session) {
      const match = sessions.find(s => s.id.startsWith(opts.session as string))
      if (!match) {
        console.error(chalk.red(`No session matching "${opts.session}"`))
        process.exit(1)
      }
      const { totalCostUsd, byModel } = await loadSessionCost(match.id)
      console.log(chalk.cyan(`Session ${match.id.slice(0, 8)}:`))
      for (const [model, cost] of Object.entries(byModel)) {
        console.log(`  ${chalk.dim(model)}: $${cost.toFixed(4)}`)
      }
      console.log(chalk.bold(`  Total: $${totalCostUsd.toFixed(4)}`))
      return
    }

    let grandTotal = 0
    for (const session of sessions) {
      const { totalCostUsd } = await loadSessionCost(session.id)
      grandTotal += totalCostUsd
      if (totalCostUsd > 0) {
        const date = new Date(session.createdAt).toLocaleDateString()
        console.log(`  ${chalk.cyan(session.id.slice(0, 8))}  ${chalk.dim(date)}  $${totalCostUsd.toFixed(4)}`)
      }
    }
    console.log(chalk.bold(`\n  Total: $${grandTotal.toFixed(4)}`))
  })

program.parse()
