import process from 'process'

type SmokeWorkspace = {
  client: string
  displayName: string
  email: string
  role: 'owner' | 'admin' | 'operator' | 'analyst' | 'billing-only'
  onboarded: boolean
  isSuperuser?: boolean
}

const PASSWORD = process.env.NXFLO_BROWSER_SMOKE_PASSWORD ?? 'Nxflo Browser Smoke 2026!'
const PG_ENV_KEYS = [
  'NXFLO_PG_DSN',
  'DATABASE_URL',
  'PGHOST',
  'PGDATABASE',
  'PGUSER',
  'PGPASSWORD',
  'PGPORT',
]

const WORKSPACES: SmokeWorkspace[] = [
  {
    client: 'smoke-owner',
    displayName: 'Smoke Owner',
    email: 'owner@nxflo-browser-smoke.test',
    role: 'owner',
    onboarded: true,
  },
  {
    client: 'smoke-analyst',
    displayName: 'Smoke Analyst',
    email: 'analyst@nxflo-browser-smoke.test',
    role: 'analyst',
    onboarded: true,
  },
  {
    client: 'smoke-pending',
    displayName: 'Smoke Pending',
    email: 'pending@nxflo-browser-smoke.test',
    role: 'owner',
    onboarded: false,
  },
  {
    client: 'smoke-superuser',
    displayName: 'Smoke Superuser',
    email: 'superuser@nxflo-browser-smoke.test',
    role: 'owner',
    onboarded: true,
    isSuperuser: true,
  },
]

function requireEnv(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required`)
  return value
}

function isolateEnvironment() {
  process.env.HOME = requireEnv('NXFLO_BROWSER_SMOKE_HOME')
  process.env.NODE_ENV = process.env.NODE_ENV ?? 'production'
  process.env.NXFLO_DISABLE_AUTOMIGRATE_FS = '1'
  process.env.NXFLO_ENABLE_PUBLIC_GOOGLE_LOGIN = '0'
  if (!process.env.NXFLO_OAUTH_STATE_SECRET?.trim()) {
    process.env.NXFLO_OAUTH_STATE_SECRET = 'nxflo-browser-smoke-oauth-state-secret'
  }
  process.env.NXFLO_WORKFLOW_POLICY_ENFORCEMENT = '1'
  process.env.NXFLO_WORKFLOW_WORKSPACE_WRITE_CONFIRMATION = '1'
  process.env.NXFLO_ONE_TIME_INVITES = '1'
  process.env.NXFLO_LEGACY_WORKSPACE_TOKEN_EXCHANGE = '1'

  for (const key of PG_ENV_KEYS) {
    delete process.env[key]
  }
}

async function seedWorkspaces() {
  const [{ ensureClientExists, saveMemoryFile }, { MEMORY_CATEGORY }, workspaces] = await Promise.all([
    import('../src/core/memory/clientMemory.js'),
    import('../src/core/memory/taxonomy.js'),
    import('../src/core/auth/workspaces.js'),
  ])

  const passwordHash = await workspaces.hashPassword(PASSWORD)
  for (const workspace of WORKSPACES) {
    await ensureClientExists(workspace.client)
    if (workspace.onboarded) {
      await saveMemoryFile(
        workspace.client,
        'brand_overview',
        `${workspace.displayName} is a browser-smoke test workspace.`,
        MEMORY_CATEGORY.brand,
      )
    }
    await workspaces.saveWorkspace({
      token: workspaces.generateToken(),
      client: workspace.client,
      displayName: workspace.displayName,
      createdAt: new Date().toISOString(),
      active: true,
      sessionVersion: 0,
      role: workspace.role,
      email: workspace.email,
      passwordHash,
      isSuperuser: workspace.isSuperuser,
    })
  }
}

async function seedWorkflowResults() {
  const { upsertWorkflow, createRun, updateRun } = await import('../src/core/storage/postgres/workflows.js')
  const workflowId = 'smoke-scheduled-agent'
  const startedAt = new Date().toISOString()

  await upsertWorkflow({
    id: workflowId,
    client: 'smoke-owner',
    name: 'Smoke daily digest',
    description: 'Seeded browser-smoke scheduled agent result.',
    nodes: [
      { id: 'schedule', type: 'schedule_trigger', position: { x: 0, y: 0 }, data: { cron: '0 9 * * *' } },
      { id: 'agent', type: 'agent_call', position: { x: 0, y: 120 }, data: { toolMode: 'read_only', budgetCeilingUsd: 0.25 } },
    ],
    edges: [{ id: 'schedule-agent', source: 'schedule', target: 'agent' }],
    enabled: true,
    nextRunAt: null,
  })

  const run = await createRun({
    id: 'smoke-scheduled-agent-run',
    client: 'smoke-owner',
    workflowId,
    trigger: 'schedule',
    triggerData: { source: 'browser-smoke' },
  })

  await updateRun(run.id, {
    status: 'success',
    nodeOutputs: {
      agent: {
        text: 'Smoke result: scheduled agent output is reviewable.',
      },
    },
    trace: [
      {
        id: 'trace-agent',
        nodeId: 'agent',
        nodeType: 'agent_call',
        label: 'Agent task',
        status: 'success',
        startedAt,
        completedAt: startedAt,
        durationMs: 8,
        output: {
          text: 'Smoke result: scheduled agent output is reviewable.',
        },
      },
    ],
    completed: true,
  })
}

async function stopServer() {
  const [{ stopWebServer }, { stopScheduler }] = await Promise.all([
    import('../src/apps/daemon/webServer.js'),
    import('../src/core/workflows/scheduler.js'),
  ])
  stopScheduler()
  await stopWebServer()
}

async function main() {
  isolateEnvironment()
  requireEnv('PORT')
  requireEnv('PUBLIC_URL')
  await seedWorkspaces()
  await seedWorkflowResults()

  const { startWebServer } = await import('../src/apps/daemon/webServer.js')
  startWebServer()
  console.log(`NXFLO_BROWSER_SMOKE_READY ${process.env.PUBLIC_URL}`)
  await new Promise(() => undefined)
}

process.on('SIGTERM', () => {
  void stopServer().finally(() => process.exit(0))
})

process.on('SIGINT', () => {
  void stopServer().finally(() => process.exit(0))
})

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : String(error)
  console.error(message)
  process.exit(1)
})
