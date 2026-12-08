import { useEffect, useMemo, useState } from 'react'
import { useAuth } from '../contexts/AuthContext.js'
import { type WorkflowSummary, workflowApi } from '../workflows/api.js'
import { type CapiEvent, type CrmActivity, type CrmContact, type CrmOwner, type CrmPipelinePayload, dataApi, extractCapiEvents, type LandingPageMetricsPayload, type LeadDispositionRow } from './api.js'
import { CrmPipelinePanel } from './CrmPipelinePanel.js'
import { DataErrorBoundary } from './ErrorBoundary.js'
import { EventsPanel } from './EventsPanel.js'
import { LandingPagesPanel } from './LandingPagesPanel.js'
import { LeadDispositionsPanel } from './LeadDispositionsPanel.js'
import { Ticker } from './Ticker.js'
import { WorkflowsPanel } from './WorkflowsPanel.js'

type Entity = 'events' | 'crm' | 'landing_pages' | 'workflows'

export function DataBrowser() {
  return (
    <DataErrorBoundary>
      <DataBrowserInner />
    </DataErrorBoundary>
  )
}

function DataBrowserInner() {
  const { session } = useAuth()
  const [entity, setEntity] = useState<Entity>('events')

  // CAPI events — refreshed every 8s when on the events panel; powers the ticker too.
  const [events, setEvents] = useState<CapiEvent[]>([])
  const [eventsLoading, setEventsLoading] = useState(true)
  const [eventsError, setEventsError] = useState<string | null>(null)
  const [metaConnected, setMetaConnected] = useState(true)

  // First-party CRM board with legacy lead-disposition fallback.
  const [crmBoard, setCrmBoard] = useState<CrmPipelinePayload | null>(null)
  const [crmLoading, setCrmLoading] = useState(true)
  const [crmSyncing, setCrmSyncing] = useState(false)
  const [crmBackfilling, setCrmBackfilling] = useState(false)
  const [crmError, setCrmError] = useState<string | null>(null)
  const [crmContacts, setCrmContacts] = useState<CrmContact[]>([])
  const [crmContactsLoading, setCrmContactsLoading] = useState(true)
  const [crmContactsError, setCrmContactsError] = useState<string | null>(null)
  const [crmOwners, setCrmOwners] = useState<CrmOwner[]>([])
  const [crmActivities, setCrmActivities] = useState<CrmActivity[]>([])
  const [crmActivitiesLoading, setCrmActivitiesLoading] = useState(true)
  const [crmActivitiesError, setCrmActivitiesError] = useState<string | null>(null)
  const [leadDispositions, setLeadDispositions] = useState<LeadDispositionRow[]>([])
  const [leadDispositionsLoading, setLeadDispositionsLoading] = useState(true)
  const [leadDispositionsSyncing, setLeadDispositionsSyncing] = useState(false)
  const [leadDispositionsError, setLeadDispositionsError] = useState<string | null>(null)

  // Landing page analytics — pageviews reconciled against CRM leads and CAPI.
  const [landingPages, setLandingPages] = useState<LandingPageMetricsPayload | null>(null)
  const [landingPagesDays, setLandingPagesDays] = useState(30)
  const [landingPagesLoading, setLandingPagesLoading] = useState(false)
  const [landingPagesError, setLandingPagesError] = useState<string | null>(null)

  // Workflows — loaded once.
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([])
  const [workflowsLoading, setWorkflowsLoading] = useState(true)
  const [workflowsError, setWorkflowsError] = useState<string | null>(null)

  async function loadEvents() {
    try {
      const payload = await dataApi.metaRealtime()
      setMetaConnected(payload.connected !== false)
      setEvents(extractCapiEvents(payload))
      setEventsError(null)
    } catch (err) {
      setEventsError(err instanceof Error ? err.message : 'Could not load events')
    } finally {
      setEventsLoading(false)
    }
  }

  async function loadLeadDispositions() {
    try {
      const payload = await dataApi.leadDispositions()
      setLeadDispositions(payload.rows)
      setLeadDispositionsError(null)
    } catch (err) {
      setLeadDispositionsError(err instanceof Error ? err.message : 'Could not load lead dispositions')
    } finally {
      setLeadDispositionsLoading(false)
    }
  }

  async function loadCrmPipeline() {
    setCrmLoading(true)
    try {
      const payload = await dataApi.crmPipeline()
      setCrmBoard(payload)
      setCrmError(null)
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : 'Could not load CRM pipeline')
      await loadLeadDispositions()
    } finally {
      setCrmLoading(false)
    }
  }

  async function loadCrmContacts() {
    setCrmContactsLoading(true)
    try {
      const payload = await dataApi.crmContacts()
      setCrmContacts(payload.contacts)
      setCrmContactsError(null)
    } catch (err) {
      setCrmContactsError(err instanceof Error ? err.message : 'Could not load CRM contacts')
    } finally {
      setCrmContactsLoading(false)
    }
  }

  async function loadCrmActivities() {
    setCrmActivitiesLoading(true)
    try {
      const payload = await dataApi.crmActivities()
      setCrmActivities(payload.activities)
      setCrmActivitiesError(null)
    } catch (err) {
      setCrmActivitiesError(err instanceof Error ? err.message : 'Could not load CRM activity')
    } finally {
      setCrmActivitiesLoading(false)
    }
  }

  async function loadCrmOwners() {
    try {
      const payload = await dataApi.crmOwners()
      setCrmOwners(payload.owners)
    } catch {
      setCrmOwners([])
    }
  }

  async function loadLandingPageMetrics(days = landingPagesDays) {
    setLandingPagesLoading(true)
    try {
      const payload = await dataApi.landingPageMetrics(days)
      setLandingPages(payload)
      setLandingPagesError(null)
    } catch (err) {
      setLandingPagesError(err instanceof Error ? err.message : 'Could not load landing page metrics')
    } finally {
      setLandingPagesLoading(false)
    }
  }

  async function refreshCrm() {
    await Promise.all([loadCrmPipeline(), loadCrmContacts(), loadCrmOwners(), loadCrmActivities()])
  }

  async function syncLeadDispositions() {
    setCrmSyncing(true)
    setLeadDispositionsSyncing(true)
    try {
      const payload = await dataApi.syncLeadDispositions()
      setLeadDispositions(payload.rows)
      const warning = payload.result.warnings.length > 0
        ? payload.result.warnings.join(' · ')
        : null
      setCrmError(warning)
      await refreshCrm()
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : 'Could not sync Pipedrive leads')
    } finally {
      setCrmSyncing(false)
      setLeadDispositionsSyncing(false)
      setLeadDispositionsLoading(false)
    }
  }

  async function backfillCrm() {
    setCrmBackfilling(true)
    try {
      await dataApi.crmBackfill()
      await refreshCrm()
    } catch (err) {
      setCrmError(err instanceof Error ? err.message : 'Could not backfill CRM')
    } finally {
      setCrmBackfilling(false)
    }
  }

  // Only poll while the events panel is actually visible. Pre-fix, the 8s
  // poll kept firing when the user was on the workflows tab, wasting a
  // request per 8s and triggering Ticker/stats memos on dead data.
  useEffect(() => {
    if (entity !== 'events') return
    void loadEvents()
    const t = setInterval(loadEvents, 8000)
    return () => clearInterval(t)
  }, [entity])

  useEffect(() => {
    void refreshCrm()
  }, [])

  useEffect(() => {
    if (entity !== 'landing_pages') return
    void loadLandingPageMetrics(landingPagesDays)
  }, [entity, landingPagesDays])

  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const { workflows } = await workflowApi.list()
        if (!cancelled) setWorkflows(workflows)
      } catch (err) {
        if (!cancelled) setWorkflowsError(err instanceof Error ? err.message : 'Could not load workflows')
      } finally {
        if (!cancelled) setWorkflowsLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  const tickerEvents = useMemo(
    () => events.slice(0, 20).map(ev => ({
      id: ev.id,
      label: ev.eventName,
      meta: [ev.userZip, new Date(ev.createdAt).toLocaleTimeString()].filter(Boolean).join(' · '),
    })),
    [events],
  )

  // Headline stat: today's deliveries. Guard every field — endpoint shapes
  // drift, and a single missing createdAt should NOT blank the page.
  const stats = useMemo(() => {
    const today = new Date().toISOString().slice(0, 10)
    const isToday = (e: CapiEvent) => typeof e.createdAt === 'string' && e.createdAt.startsWith(today)
    const deliveries = events.filter(e => e.success && isToday(e)).length
    const failures = events.filter(e => !e.success && isToday(e)).length
    const crmDeals = crmBoard?.stages.flatMap(stage => stage.deals) ?? []
    const openDeals = crmDeals.filter(deal => !['won', 'lost', 'spam'].includes(deal.status)).length
    return { deliveries, failures, total: events.length, openDeals }
  }, [events, crmBoard])

  const counts = {
    events: events.length,
    crm: crmBoard?.stages.reduce((sum, stage) => sum + stage.deals.length, 0) ?? leadDispositions.length,
    landing_pages: landingPages?.rows.length ?? 0,
    workflows: workflows.length,
  }

  const refreshCurrent = () => {
    if (entity === 'events') return void loadEvents()
    if (entity === 'crm') return void refreshCrm()
    if (entity === 'landing_pages') return void loadLandingPageMetrics()
    if (entity === 'workflows') return void workflowApi.list()
      .then(({ workflows }) => setWorkflows(workflows))
      .catch(err => setWorkflowsError(err instanceof Error ? err.message : 'Could not load workflows'))
  }

  const canWriteCrm = session?.permissions?.includes('data_write') ?? false

  return (
    <div className="ed-page">
      <header className="ed-page-header">
        <div className="lhs">
          <h1>
            data
            <em>nxflo://workspace</em>
          </h1>
        </div>
        <button className="ed-btn ed-btn-ghost" onClick={refreshCurrent}>Refresh</button>
      </header>

      <Ticker events={tickerEvents} emptyMessage="No conversion events received in the last 24h." />

      <div className="ed-stats-strip">
        <div className="ed-card-stat">
          <div className="ed-stat-label">Delivered today</div>
          <div className="ed-stat-num signal">{stats.deliveries}</div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Failed today</div>
          <div className="ed-stat-num" style={{ color: stats.failures > 0 ? 'var(--aw-status-error)' : 'var(--aw-text-secondary)' }}>
            {stats.failures}
          </div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Open deals</div>
          <div className="ed-stat-num signal">{stats.openDeals}</div>
        </div>
        <div className="ed-card-stat">
          <div className="ed-stat-label">Events on file</div>
          <div className="ed-stat-num">{stats.total}</div>
        </div>
      </div>

      <div className="ed-workspace-layout">
        <nav className="ed-rail">
          <div className="ed-rail-section">workspace</div>
          <button
            className={`ed-rail-item ${entity === 'events' ? 'is-active' : ''}`}
            onClick={() => setEntity('events')}
          >
            <span>capi_events</span>
            <span className="ed-rail-count">{counts.events}</span>
          </button>
          <button
            className={`ed-rail-item ${entity === 'crm' ? 'is-active' : ''}`}
            onClick={() => setEntity('crm')}
          >
            <span>crm_pipeline</span>
            <span className="ed-rail-count">{counts.crm}</span>
          </button>
          <button
            className={`ed-rail-item ${entity === 'landing_pages' ? 'is-active' : ''}`}
            onClick={() => setEntity('landing_pages')}
          >
            <span>landing_pages</span>
            <span className="ed-rail-count">{counts.landing_pages}</span>
          </button>
          <button
            className={`ed-rail-item ${entity === 'workflows' ? 'is-active' : ''}`}
            onClick={() => setEntity('workflows')}
          >
            <span>workflows</span>
            <span className="ed-rail-count">{counts.workflows}</span>
          </button>
        </nav>

        {entity === 'events' && (
          <EventsPanel
            events={events}
            loading={eventsLoading}
            error={eventsError ?? (!metaConnected ? 'Meta Ads not connected — connect it in Integrations to start the event feed.' : null)}
            refresh={loadEvents}
          />
        )}
        {entity === 'crm' && crmBoard && (
          <CrmPipelinePanel
            board={crmBoard}
            loading={crmLoading}
            syncing={crmSyncing}
            backfilling={crmBackfilling}
            error={crmError}
            contacts={crmContacts}
            owners={crmOwners}
            contactsLoading={crmContactsLoading}
            contactsError={crmContactsError}
            activities={crmActivities}
            activitiesLoading={crmActivitiesLoading}
            activitiesError={crmActivitiesError}
            canWrite={canWriteCrm}
            refresh={refreshCrm}
            sync={syncLeadDispositions}
            backfill={backfillCrm}
            createDeal={async input => {
              await dataApi.createCrmDeal(input)
              await refreshCrm()
            }}
            createContact={async input => {
              await dataApi.createCrmContact(input)
              await refreshCrm()
            }}
            updateContact={async (id, patch) => {
              await dataApi.updateCrmContact(id, patch)
              await refreshCrm()
            }}
            mergeContacts={async (targetId, sourceContactId) => {
              await dataApi.mergeCrmContacts(targetId, sourceContactId)
              await refreshCrm()
            }}
            updateDeal={async (id, patch) => {
              await dataApi.updateCrmDeal(id, patch)
              await loadCrmPipeline()
            }}
            createActivity={async input => {
              await dataApi.createCrmActivity(input)
              await Promise.all([loadCrmPipeline(), loadCrmActivities()])
            }}
          />
        )}
        {entity === 'crm' && !crmBoard && (
          <LeadDispositionsPanel
            rows={leadDispositions}
            loading={crmLoading || leadDispositionsLoading}
            syncing={crmSyncing || leadDispositionsSyncing}
            error={crmError ?? leadDispositionsError}
            refresh={loadCrmPipeline}
            sync={syncLeadDispositions}
            onUpdateRow={(row) => setLeadDispositions(prev => prev.map(item => item.id === row.id ? row : item))}
          />
        )}
        {entity === 'workflows' && (
          <WorkflowsPanel
            workflows={workflows}
            loading={workflowsLoading}
            error={workflowsError}
          />
        )}
        {entity === 'landing_pages' && (
          <LandingPagesPanel
            payload={landingPages}
            loading={landingPagesLoading}
            error={landingPagesError}
            days={landingPagesDays}
            setDays={setLandingPagesDays}
            refresh={loadLandingPageMetrics}
          />
        )}
      </div>

      {/* Status bar lives on AppShell now — persistent across every route. */}
    </div>
  )
}
