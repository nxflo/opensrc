import { type CSSProperties, useEffect, useMemo, useState } from 'react'
import {
  type CrmActivity,
  type CrmActivityInput,
  type CrmContact,
  type CrmContactInput,
  type CrmContactPatch,
  type CrmCustomFields,
  type CrmDeal,
  type CrmDealInput,
  type CrmDealPatch,
  type CrmOwner,
  type CrmPipelinePayload,
  type CrmStage,
} from './api.js'

interface CrmPipelinePanelProps {
  board: CrmPipelinePayload | null
  loading: boolean
  syncing: boolean
  backfilling: boolean
  error: string | null
  contacts: CrmContact[]
  owners: CrmOwner[]
  contactsLoading: boolean
  contactsError: string | null
  activities: CrmActivity[]
  activitiesLoading: boolean
  activitiesError: string | null
  canWrite: boolean
  refresh: () => void | Promise<void>
  sync: () => Promise<void>
  backfill: () => Promise<void>
  createDeal: (input: CrmDealInput) => Promise<void>
  createContact: (input: CrmContactInput) => Promise<void>
  updateContact: (id: string, patch: CrmContactPatch) => Promise<void>
  mergeContacts: (targetId: string, sourceContactId: string) => Promise<void>
  updateDeal: (id: string, patch: CrmDealPatch) => Promise<void>
  createActivity: (input: CrmActivityInput) => Promise<void>
}

type ViewMode = 'board' | 'rows' | 'contacts'
type CreateMode = 'lead' | 'contact' | null

interface LeadDraft {
  contactId?: string | null
  displayName?: string
  email?: string
  phone?: string
  companyName?: string
  title?: string
  ownerUserId?: string | null
  customFields?: CrmCustomFields
}

interface ContactDraft {
  displayName?: string
  email?: string
  phone?: string
  companyName?: string
  title?: string
  ownerUserId?: string | null
  customFields?: CrmCustomFields
}

const STATUS_LABELS: Record<CrmDeal['status'], string> = {
  open: 'OPEN',
  won: 'WON',
  lost: 'LOST',
  spam: 'SPAM',
}

const S: Record<string, CSSProperties> = {
  panel: {
    display: 'flex',
    flex: 1,
    minHeight: 0,
  },
  main: {
    flex: 1,
    minWidth: 0,
    display: 'flex',
    flexDirection: 'column',
  },
  board: {
    display: 'grid',
    gridAutoColumns: 'minmax(250px, 1fr)',
    gridAutoFlow: 'column',
    gap: 10,
    height: '100%',
    overflowX: 'auto',
    overflowY: 'hidden',
    padding: 12,
  },
  column: {
    minWidth: 250,
    border: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-container)',
    borderRadius: 'var(--aw-radius-md)',
    display: 'flex',
    flexDirection: 'column',
    minHeight: 0,
  },
  columnActive: {
    borderColor: 'var(--aw-orange)',
    boxShadow: '0 0 0 1px var(--aw-orange-glow)',
  },
  columnHeader: {
    display: 'flex',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 8,
    padding: '10px 10px 8px',
    borderBottom: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-header)',
  },
  columnTitle: {
    display: 'flex',
    flexDirection: 'column',
    gap: 4,
    minWidth: 0,
  },
  columnBody: {
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    overflowY: 'auto',
    padding: 8,
    minHeight: 0,
    flex: 1,
  },
  card: {
    border: '1px solid var(--aw-line)',
    borderRadius: 'var(--aw-radius-md)',
    background: 'var(--aw-bg-input)',
    padding: 10,
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    cursor: 'grab',
    minHeight: 118,
  },
  selectedCard: {
    borderColor: 'var(--aw-orange)',
    background: 'var(--aw-bg-row-select)',
  },
  cardTop: {
    display: 'flex',
    justifyContent: 'space-between',
    gap: 8,
    alignItems: 'flex-start',
  },
  cardMeta: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: 6,
    alignItems: 'center',
    fontSize: 11,
    color: 'var(--aw-text-secondary)',
  },
  compactSelect: {
    width: '100%',
    background: 'var(--aw-bg-input)',
    color: 'var(--aw-text)',
    border: '1px solid var(--aw-line)',
    borderRadius: 3,
    padding: '5px 6px',
    fontFamily: 'var(--aw-mono)',
    fontSize: 11,
  },
  formGrid: {
    display: 'grid',
    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
    gap: 8,
    padding: 12,
    borderBottom: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-container)',
  },
  leadStrip: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    padding: '10px 12px',
    borderBottom: '1px solid var(--aw-line)',
    background: 'var(--aw-bg-container)',
  },
}

function timeAgo(iso: string | null | undefined): string {
  if (!iso) return '--'
  const timestamp = new Date(iso).getTime()
  if (!Number.isFinite(timestamp)) return '--'
  const diff = Date.now() - timestamp
  if (diff < 0) return 'in future'
  const s = Math.floor(diff / 1000)
  if (s < 60) return `${s}s ago`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h ago`
  return `${Math.floor(h / 24)}d ago`
}

function statusClass(status: CrmDeal['status']): string {
  if (status === 'won') return 'ed-pill ed-pill-jade'
  if (status === 'lost' || status === 'spam') return 'ed-pill ed-pill-rust'
  return 'ed-pill ed-pill-signal'
}

function stageClass(stage: CrmStage): string {
  if (stage.terminalStatus === 'won') return 'ed-pill ed-pill-jade'
  if (stage.terminalStatus === 'lost' || stage.terminalStatus === 'spam') return 'ed-pill ed-pill-rust'
  if (stage.probability >= 50) return 'ed-pill ed-pill-signal'
  return 'ed-pill ed-pill-mute'
}

function money(value: number | null | undefined, currency: string | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '--'
  const safeCurrency = /^[a-z]{3}$/i.test(currency ?? '') ? currency!.toUpperCase() : 'USD'
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: safeCurrency,
      maximumFractionDigits: 0,
    }).format(value)
  } catch {
    return new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 }).format(value)
  }
}

function stageValue(deals: CrmDeal[]): string {
  const total = deals.reduce((sum, deal) => (
    deal.value != null && Number.isFinite(deal.value) ? sum + deal.value : sum
  ), 0)
  if (total <= 0) return '--'
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: 'USD',
    notation: 'compact',
    maximumFractionDigits: 1,
  }).format(total)
}

function contactLine(deal: CrmDeal): string {
  return deal.contact?.displayName ?? deal.contact?.email ?? deal.contact?.phone ?? 'No contact'
}

function companyLine(deal: CrmDeal): string {
  return deal.company?.name ?? 'No company'
}

function contactName(contact: CrmContact): string {
  const fullName = [contact.firstName, contact.lastName].filter(Boolean).join(' ')
  if (contact.displayName) return contact.displayName
  return fullName || contact.email || contact.phone || 'Unnamed contact'
}

function contactDetail(contact: CrmContact): string {
  return [contact.email, contact.phone].filter(Boolean).join(' / ') || '--'
}

function ownerName(owner: Pick<CrmOwner, 'displayName' | 'email'> | null | undefined): string {
  if (!owner) return 'Unassigned'
  return owner.displayName || owner.email
}

function dealOwnerLabel(deal: CrmDeal): string {
  return ownerName(deal.owner ?? (deal.ownerEmail ? { displayName: deal.ownerName, email: deal.ownerEmail } : null))
}

function contactOwnerLabel(contact: CrmContact): string {
  return ownerName(contact.ownerEmail ? { displayName: contact.ownerName, email: contact.ownerEmail } : null)
}

function SourceLabel({ value }: { value?: string | null }) {
  const source = value?.trim() || 'nxflo'
  if (source.toLowerCase() === 'nxflo') {
    return <span className="brand-wordmark">nxflo</span>
  }
  return <>{source}</>
}

function customFieldsToDraft(fields: CrmCustomFields | null | undefined): string {
  return Object.entries(fields ?? {})
    .map(([key, value]) => `${key}: ${value ?? ''}`)
    .join('\n')
}

function customFieldsFromDraft(value: string): CrmCustomFields {
  const fields: CrmCustomFields = {}
  for (const line of value.split('\n').slice(0, 20)) {
    const separator = line.indexOf(':')
    if (separator < 0) continue
    const key = line.slice(0, separator).trim().slice(0, 60)
    if (!key) continue
    fields[key] = parseCustomFieldValue(line.slice(separator + 1).trim())
  }
  return fields
}

function parseCustomFieldValue(value: string): string | number | boolean | null {
  if (!value) return null
  if (value === 'true') return true
  if (value === 'false') return false
  if (value === 'null') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && /^-?\d+(\.\d+)?$/.test(value) ? parsed : value.slice(0, 500)
}

function customFieldSearchText(fields: CrmCustomFields | null | undefined): string {
  return Object.entries(fields ?? {})
    .map(([key, value]) => `${key} ${value ?? ''}`)
    .join(' ')
    .toLowerCase()
}

function CustomFieldsView({ fields }: { fields: CrmCustomFields | null | undefined }) {
  const entries = Object.entries(fields ?? {})
  if (entries.length === 0) return <span>--</span>
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      {entries.slice(0, 6).map(([key, value]) => (
        <span key={key} className="ed-pill ed-pill-mute">{key}: {String(value ?? '')}</span>
      ))}
    </div>
  )
}

function mergeCandidateLabel(contact: CrmContact): string {
  const detail = contactDetail(contact)
  if (detail === '--') return contactName(contact)
  return `${contactName(contact)} - ${detail}`
}

function leadDraftFromContact(contact: CrmContact): LeadDraft {
  return {
    contactId: contact.id,
    displayName: contactName(contact),
    email: contact.email ?? '',
    phone: contact.phone ?? '',
    ownerUserId: contact.ownerUserId,
    customFields: contact.customFields,
  }
}

function contactDraftFromContact(contact: CrmContact): ContactDraft {
  return {
    displayName: contact.displayName ?? contactName(contact),
    email: contact.email ?? '',
    phone: contact.phone ?? '',
    title: contact.title ?? '',
    ownerUserId: contact.ownerUserId,
    customFields: contact.customFields,
  }
}

function parseMoney(value: string): number | null {
  const trimmed = value.replace(/[$,]/g, '').trim()
  if (!trimmed) return null
  const parsed = Number(trimmed)
  return Number.isFinite(parsed) ? parsed : null
}

function allDeals(board: CrmPipelinePayload | null): CrmDeal[] {
  if (!board) return []
  return board.stages.flatMap(stage => stage.deals)
}

export function CrmPipelinePanel({
  board,
  loading,
  syncing,
  backfilling,
  error,
  contacts,
  owners,
  contactsLoading,
  contactsError,
  activities,
  activitiesLoading,
  activitiesError,
  canWrite,
  refresh,
  sync,
  backfill,
  createDeal,
  createContact,
  updateContact,
  mergeContacts,
  updateDeal,
  createActivity,
}: CrmPipelinePanelProps) {
  const [filter, setFilter] = useState('')
  const [viewMode, setViewMode] = useState<ViewMode>('board')
  const [createMode, setCreateMode] = useState<CreateMode>(null)
  const [leadDraft, setLeadDraft] = useState<LeadDraft | null>(null)
  const [editingContact, setEditingContact] = useState<CrmContact | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dragOverStageId, setDragOverStageId] = useState<string | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)

  const deals = useMemo(() => allDeals(board), [board])
  const selected = useMemo(() => deals.find(deal => deal.id === selectedId) ?? null, [deals, selectedId])
  const selectedContact = useMemo(
    () => contacts.find(contact => contact.id === selectedContactId) ?? null,
    [contacts, selectedContactId],
  )
  const selectedActivities = useMemo(() => {
    if (!selected) return []
    return activities.filter(activity =>
      activity.dealId === selected.id ||
      (selected.contactId != null && activity.contactId === selected.contactId) ||
      (selected.companyId != null && activity.companyId === selected.companyId),
    )
  }, [activities, selected])
  const selectedContactActivities = useMemo(() => {
    if (!selectedContact) return []
    return activities.filter(activity => activity.contactId === selectedContact.id)
  }, [activities, selectedContact])
  const mergeCandidates = useMemo(() => {
    if (!selectedContact) return []
    return contacts.filter(contact => contact.id !== selectedContact.id)
  }, [contacts, selectedContact])
  const filteredContacts = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!q) return contacts
    return contacts.filter(contact =>
      contactName(contact).toLowerCase().includes(q) ||
      (contact.email ?? '').toLowerCase().includes(q) ||
      (contact.phone ?? '').toLowerCase().includes(q) ||
      (contact.title ?? '').toLowerCase().includes(q) ||
      (contact.source ?? '').toLowerCase().includes(q) ||
      contactOwnerLabel(contact).toLowerCase().includes(q) ||
      customFieldSearchText(contact.customFields).includes(q),
    )
  }, [contacts, filter])

  const filteredStages = useMemo(() => {
    const q = filter.trim().toLowerCase()
    if (!board || !q) return board?.stages ?? []
    return board.stages.map(stage => ({
      ...stage,
      deals: stage.deals.filter(deal =>
        deal.title.toLowerCase().includes(q) ||
        contactLine(deal).toLowerCase().includes(q) ||
        companyLine(deal).toLowerCase().includes(q) ||
        (deal.source ?? '').toLowerCase().includes(q) ||
        (deal.notes ?? '').toLowerCase().includes(q) ||
        dealOwnerLabel(deal).toLowerCase().includes(q) ||
        customFieldSearchText(deal.customFields).includes(q),
      ),
    }))
  }, [board, filter])

  const filteredCount = filteredStages.reduce((sum, stage) => sum + stage.deals.length, 0)
  const shownCount = viewMode === 'contacts' ? filteredContacts.length : filteredCount
  const totalCount = viewMode === 'contacts' ? contacts.length : deals.length
  const busy = loading || syncing || backfilling
  const visibleError = error ?? (viewMode === 'contacts' ? contactsError : null) ?? localError

  const moveDeal = async (deal: CrmDeal, stageId: string) => {
    if (!canWrite || deal.stageId === stageId) return
    setSavingId(deal.id)
    setLocalError(null)
    try {
      await updateDeal(deal.id, { stageId })
    } catch (err) {
      setLocalError(err instanceof Error ? err.message : 'Could not move deal')
    } finally {
      setSavingId(null)
    }
  }

  const dropOnStage = (stageId: string) => {
    const deal = deals.find(item => item.id === draggingId)
    setDraggingId(null)
    setDragOverStageId(null)
    if (deal) void moveDeal(deal, stageId)
  }

  const openLeadForm = (draft: LeadDraft | null = null) => {
    setLeadDraft(draft)
    setCreateMode('lead')
  }

  const closeCreateForm = () => {
    setCreateMode(null)
    setLeadDraft(null)
    setEditingContact(null)
  }

  const openContactForm = (contact: CrmContact | null = null) => {
    setEditingContact(contact)
    setCreateMode('contact')
  }

  const mergeSelectedContact = async (sourceContactId: string) => {
    if (!selectedContact) return
    setLocalError(null)
    await mergeContacts(selectedContact.id, sourceContactId)
    setSelectedContactId(selectedContact.id)
  }

  return (
    <div style={S.panel}>
      <div style={S.main}>
        <div className="ed-filter-bar">
          <input
            className="ed-input"
            placeholder="Search CRM"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
          <span className="ed-meta">
            <span className="ed-num">{shownCount}</span> of <span className="ed-num">{totalCount}</span> shown
          </span>
          <button
            className={`ed-btn ${viewMode === 'board' ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
            onClick={() => {
              setViewMode('board')
              setSelectedContactId(null)
            }}
          >
            Board
          </button>
          <button
            className={`ed-btn ${viewMode === 'rows' ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
            onClick={() => {
              setViewMode('rows')
              setSelectedContactId(null)
            }}
          >
            Rows
          </button>
          <button
            className={`ed-btn ${viewMode === 'contacts' ? 'ed-btn-signal' : 'ed-btn-ghost'}`}
            onClick={() => {
              setViewMode('contacts')
              setSelectedId(null)
            }}
          >
            Contacts
          </button>
          <span style={{ flex: 1 }} />
          {canWrite && (
            <>
              <button className="ed-btn ed-btn-ghost" onClick={() => createMode === 'contact' ? closeCreateForm() : openContactForm()}>
                Add Contact
              </button>
              <button className="ed-btn ed-btn-signal" onClick={() => createMode === 'lead' ? closeCreateForm() : openLeadForm()}>
                Create Lead
              </button>
            </>
          )}
          <button className="ed-btn ed-btn-ghost" onClick={refresh} disabled={busy}>
            {loading ? '...' : 'Refresh'}
          </button>
          <button className="ed-btn ed-btn-ghost" onClick={() => void backfill()} disabled={busy || !canWrite}>
            {backfilling ? 'Backfilling...' : 'Backfill'}
          </button>
          <button className="ed-btn ed-btn-signal" onClick={() => void sync()} disabled={busy || !canWrite}>
            {syncing ? 'Syncing...' : 'Sync Pipedrive'}
          </button>
        </div>

        {canWrite && createMode !== 'lead' && (
          <LeadIntakeStrip onCreate={() => openLeadForm()} />
        )}

        {createMode === 'lead' && (
          <NewLeadForm
            key={leadDraft?.contactId ?? 'blank-lead'}
            initial={leadDraft}
            owners={owners}
            stages={board?.stages ?? []}
            onCancel={closeCreateForm}
            onSubmit={async input => {
              await createDeal(input)
              closeCreateForm()
              setViewMode('board')
            }}
          />
        )}

        {createMode === 'contact' && (
          <NewContactForm
            key={editingContact?.id ?? 'blank-contact'}
            initial={editingContact ? contactDraftFromContact(editingContact) : null}
            owners={owners}
            mode={editingContact ? 'edit' : 'create'}
            onCancel={closeCreateForm}
            onSubmit={async input => {
              if (editingContact) {
                await updateContact(editingContact.id, input)
              } else {
                await createContact(input)
              }
              closeCreateForm()
              setViewMode('contacts')
            }}
          />
        )}

        <div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
          {visibleError && (
            <div style={{ padding: '20px 22px', color: 'var(--aw-status-error)', fontSize: 12 }}>
              {visibleError}
            </div>
          )}
          {!error && viewMode !== 'contacts' && deals.length === 0 && !loading && (
            <div className="ed-empty">
              <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No deals</div>
              <div className="title">No CRM deals yet.</div>
            </div>
          )}
          {deals.length > 0 && viewMode === 'board' && (
            <PipelineBoard
              stages={filteredStages}
              selectedId={selectedId}
              savingId={savingId}
              dragOverStageId={dragOverStageId}
              canWrite={canWrite}
              onSelect={(id) => setSelectedId(prev => prev === id ? null : id)}
              onDragStart={setDraggingId}
              onDragEnd={() => {
                setDraggingId(null)
                setDragOverStageId(null)
              }}
              onDragOver={setDragOverStageId}
              onDrop={dropOnStage}
              onMoveDeal={moveDeal}
            />
          )}
          {deals.length > 0 && viewMode === 'rows' && (
            <CrmRowsTable
              deals={filteredStages.flatMap(stage => stage.deals)}
              stages={board?.stages ?? []}
              selectedId={selectedId}
              savingId={savingId}
              canWrite={canWrite}
              onSelect={(id) => setSelectedId(prev => prev === id ? null : id)}
              onMoveDeal={moveDeal}
            />
          )}
          {viewMode === 'contacts' && (
            <CrmContactsTable
              contacts={filteredContacts}
              loading={contactsLoading}
              selectedId={selectedContactId}
              canWrite={canWrite}
              onAddContact={() => openContactForm()}
              onSelect={id => setSelectedContactId(prev => prev === id ? null : id)}
              onEditContact={openContactForm}
              onCreateLead={contact => openLeadForm(leadDraftFromContact(contact))}
            />
          )}
        </div>
      </div>

      {viewMode !== 'contacts' && selected && (
        <DealDetailPanel
          deal={selected}
          stages={board?.stages ?? []}
          owners={owners}
          canWrite={canWrite}
          onPatch={async patch => {
            setSavingId(selected.id)
            try {
              await updateDeal(selected.id, patch)
            } finally {
              setSavingId(null)
            }
          }}
          onCreateActivity={createActivity}
          activities={selectedActivities}
          activitiesLoading={activitiesLoading}
          activitiesError={activitiesError}
        />
      )}
      {viewMode === 'contacts' && selectedContact && (
        <ContactDetailPanel
          contact={selectedContact}
          mergeCandidates={mergeCandidates}
          canWrite={canWrite}
          onEdit={openContactForm}
          onCreateLead={contact => openLeadForm(leadDraftFromContact(contact))}
          onMerge={mergeSelectedContact}
          onCreateActivity={createActivity}
          activities={selectedContactActivities}
          activitiesLoading={activitiesLoading}
          activitiesError={activitiesError}
        />
      )}
    </div>
  )
}

function CrmContactsTable({
  contacts,
  loading,
  selectedId,
  canWrite,
  onAddContact,
  onSelect,
  onEditContact,
  onCreateLead,
}: {
  contacts: CrmContact[]
  loading: boolean
  selectedId: string | null
  canWrite: boolean
  onAddContact: () => void
  onSelect: (id: string) => void
  onEditContact: (contact: CrmContact) => void
  onCreateLead: (contact: CrmContact) => void
}) {
  if (loading) {
    return (
      <div className="ed-empty">
        <div className="title">Loading contacts...</div>
      </div>
    )
  }

  if (contacts.length === 0) {
    return (
      <div className="ed-empty">
        <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>No contacts</div>
        <div className="title">No CRM contacts yet.</div>
        {canWrite && (
          <button className="ed-btn ed-btn-signal" onClick={onAddContact} style={{ marginTop: 10 }}>
            Add Contact
          </button>
        )}
      </div>
    )
  }

  return (
    <div style={{ height: '100%', overflowY: 'auto' }}>
      <table className="ed-table">
        <thead>
          <tr>
            <th>Contact</th>
            <th>Email / Phone</th>
            <th>Title</th>
            <th>Owner</th>
            <th>Source</th>
            {canWrite && <th style={{ width: 90 }}>Edit</th>}
            {canWrite && <th style={{ width: 120 }}>Lead</th>}
            <th style={{ textAlign: 'right' }}>Updated</th>
          </tr>
        </thead>
        <tbody>
          {contacts.map(contact => (
            <tr
              key={contact.id}
              className={selectedId === contact.id ? 'is-selected' : undefined}
              onClick={() => onSelect(contact.id)}
            >
              <td>
                <div style={{ fontWeight: 500 }}>{contactName(contact)}</div>
                <div className="id" style={{ marginTop: 3 }}>{contact.id}</div>
              </td>
              <td>{contactDetail(contact)}</td>
              <td>{contact.title ?? '--'}</td>
              <td>{contactOwnerLabel(contact)}</td>
              <td><SourceLabel value={contact.source} /></td>
              {canWrite && (
                <td>
                  <button
                    className="ed-btn ed-btn-ghost"
                    onClick={event => {
                      event.stopPropagation()
                      onEditContact(contact)
                    }}
                  >
                    Edit
                  </button>
                </td>
              )}
              {canWrite && (
                <td>
                  <button
                    className="ed-btn ed-btn-ghost"
                    onClick={event => {
                      event.stopPropagation()
                      onCreateLead(contact)
                    }}
                  >
                    Create Lead
                  </button>
                </td>
              )}
              <td className="time" style={{ textAlign: 'right' }}>{timeAgo(contact.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function LeadIntakeStrip({ onCreate }: { onCreate: () => void }) {
  return (
    <section style={S.leadStrip}>
      <div style={{ minWidth: 0 }}>
        <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>CRM INTAKE</div>
        <div style={{ fontWeight: 700, color: 'var(--aw-text-strong)', marginTop: 2 }}>Create a new lead</div>
      </div>
      <button className="ed-btn ed-btn-signal" onClick={onCreate}>Create Lead</button>
    </section>
  )
}

interface PipelineBoardProps {
  stages: CrmStage[]
  selectedId: string | null
  savingId: string | null
  dragOverStageId: string | null
  canWrite: boolean
  onSelect: (id: string) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onDragOver: (stageId: string | null) => void
  onDrop: (stageId: string) => void
  onMoveDeal: (deal: CrmDeal, stageId: string) => void
}

function PipelineBoard(props: PipelineBoardProps) {
  return (
    <div style={S.board}>
      {props.stages.map(stage => (
        <PipelineColumn key={stage.id} stage={stage} {...props} />
      ))}
    </div>
  )
}

function PipelineColumn({
  stage,
  selectedId,
  savingId,
  dragOverStageId,
  canWrite,
  onSelect,
  onDragStart,
  onDragEnd,
  onDragOver,
  onDrop,
  onMoveDeal,
}: PipelineBoardProps & { stage: CrmStage }) {
  const active = dragOverStageId === stage.id
  return (
    <section
      style={{ ...S.column, ...(active ? S.columnActive : {}) }}
      onDragOver={(event) => {
        if (!canWrite) return
        event.preventDefault()
        onDragOver(stage.id)
      }}
      onDragLeave={() => onDragOver(null)}
      onDrop={(event) => {
        event.preventDefault()
        onDrop(stage.id)
      }}
    >
      <div style={S.columnHeader}>
        <div style={S.columnTitle}>
          <span className={stageClass(stage)}>{stage.name.toUpperCase()}</span>
          <span className="ed-meta">{stageValue(stage.deals)}</span>
        </div>
        <span className="ed-num">{stage.deals.length}</span>
      </div>
      <div style={S.columnBody}>
        {stage.deals.length === 0 && (
          <div style={{ color: 'var(--aw-text-disabled)', fontSize: 12, padding: '8px 4px' }}>Empty</div>
        )}
        {stage.deals.map(deal => (
          <PipelineCard
            key={deal.id}
            deal={deal}
            selected={selectedId === deal.id}
            saving={savingId === deal.id}
            canWrite={canWrite}
            onSelect={onSelect}
            onDragStart={onDragStart}
            onDragEnd={onDragEnd}
            onMoveDeal={onMoveDeal}
          />
        ))}
      </div>
    </section>
  )
}

interface PipelineCardProps {
  deal: CrmDeal
  selected: boolean
  saving: boolean
  canWrite: boolean
  onSelect: (id: string) => void
  onDragStart: (id: string) => void
  onDragEnd: () => void
  onMoveDeal: (deal: CrmDeal, stageId: string) => void
}

function PipelineCard({
  deal,
  selected,
  saving,
  canWrite,
  onSelect,
  onDragStart,
  onDragEnd,
}: PipelineCardProps) {
  return (
    <article
      draggable={canWrite && !saving}
      style={{ ...S.card, ...(selected ? S.selectedCard : {}), opacity: saving ? 0.6 : 1 }}
      onClick={() => onSelect(deal.id)}
      onDragStart={(event) => {
        event.dataTransfer.setData('text/plain', deal.id)
        event.dataTransfer.effectAllowed = 'move'
        onDragStart(deal.id)
      }}
      onDragEnd={onDragEnd}
    >
      <div style={S.cardTop}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 13, color: 'var(--aw-text-strong)', overflowWrap: 'anywhere' }}>
            {deal.title}
          </div>
          <div style={{ marginTop: 3, color: 'var(--aw-text-secondary)', fontSize: 11 }}>
            {contactLine(deal)}
          </div>
        </div>
        <span className="ed-num">{money(deal.value, deal.currency)}</span>
      </div>
      <div style={S.cardMeta}>
        <span>{companyLine(deal)}</span>
        <span>.</span>
        <span>{dealOwnerLabel(deal)}</span>
        <span>.</span>
        <span><SourceLabel value={deal.source} /></span>
      </div>
      <div style={S.cardMeta}>
        <span className={statusClass(deal.status)}>{STATUS_LABELS[deal.status]}</span>
        <span>{timeAgo(deal.updatedAt)}</span>
      </div>
    </article>
  )
}

interface CrmRowsTableProps {
  deals: CrmDeal[]
  stages: CrmStage[]
  selectedId: string | null
  savingId: string | null
  canWrite: boolean
  onSelect: (id: string) => void
  onMoveDeal: (deal: CrmDeal, stageId: string) => void
}

function CrmRowsTable({ deals, stages, selectedId, savingId, canWrite, onSelect, onMoveDeal }: CrmRowsTableProps) {
  return (
    <div style={{ height: '100%', overflowY: 'auto' }}>
      <table className="ed-table">
        <thead>
          <tr>
            <th>Deal</th>
            <th>Contact</th>
            <th>Company</th>
            <th>Owner</th>
            <th>Status</th>
            <th style={{ width: 160 }}>Stage</th>
            <th style={{ textAlign: 'right' }}>Value</th>
            <th style={{ textAlign: 'right' }}>Updated</th>
          </tr>
        </thead>
        <tbody>
          {deals.map(deal => (
            <tr
              key={deal.id}
              className={selectedId === deal.id ? 'is-selected' : undefined}
              onClick={() => onSelect(deal.id)}
            >
              <td>
                <div style={{ fontWeight: 500 }}>{deal.title}</div>
                <div className="id" style={{ marginTop: 3 }}>{deal.id}</div>
              </td>
              <td>{contactLine(deal)}</td>
              <td>{companyLine(deal)}</td>
              <td>{dealOwnerLabel(deal)}</td>
              <td><span className={statusClass(deal.status)}>{STATUS_LABELS[deal.status]}</span></td>
              <td onClick={event => event.stopPropagation()}>
                <select
                  value={deal.stageId}
                  disabled={!canWrite || savingId === deal.id}
                  onChange={event => onMoveDeal(deal, event.target.value)}
                  style={S.compactSelect}
                >
                  {stages.map(stage => (
                    <option key={stage.id} value={stage.id}>{stage.name}</option>
                  ))}
                </select>
              </td>
              <td className="num">{money(deal.value, deal.currency)}</td>
              <td className="time" style={{ textAlign: 'right' }}>{timeAgo(deal.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function leadTitleFrom(input: {
  title: string
  displayName: string
  companyName: string
  email: string
  phone: string
}): string {
  const explicit = input.title.trim()
  if (explicit) return explicit
  const fallback = input.displayName.trim()
    || input.companyName.trim()
    || input.email.trim()
    || input.phone.trim()
  return fallback ? `Lead from ${fallback}` : ''
}

function NewLeadForm({
  initial,
  owners,
  stages,
  onSubmit,
  onCancel,
}: {
  initial: LeadDraft | null
  owners: CrmOwner[]
  stages: CrmStage[]
  onSubmit: (input: CrmDealInput) => Promise<void>
  onCancel: () => void
}) {
  const [title, setTitle] = useState(initial?.title ?? '')
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '')
  const [email, setEmail] = useState(initial?.email ?? '')
  const [phone, setPhone] = useState(initial?.phone ?? '')
  const [companyName, setCompanyName] = useState(initial?.companyName ?? '')
  const [ownerUserId, setOwnerUserId] = useState(initial?.ownerUserId ?? '')
  const [customFields, setCustomFields] = useState(customFieldsToDraft(initial?.customFields))
  const [value, setValue] = useState('')
  const [stageId, setStageId] = useState(stages[0]?.id ?? '')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!stageId && stages[0]) setStageId(stages[0].id)
  }, [stageId, stages])

  const submit = async () => {
    const titleValue = leadTitleFrom({ title, displayName, companyName, email, phone })
    if (!titleValue) return
    setSaving(true)
    try {
      await onSubmit({
        title: titleValue,
        contactId: initial?.contactId ?? null,
        displayName,
        email,
        phone,
        companyName,
        ownerUserId: ownerUserId || null,
        customFields: customFieldsFromDraft(customFields),
        value: parseMoney(value),
        currency: 'USD',
        stageId,
      })
    } finally {
      setSaving(false)
    }
  }

  const canSubmit = Boolean(leadTitleFrom({ title, displayName, companyName, email, phone }))

  return (
    <section style={S.formGrid} aria-label="Create lead form">
      <div style={{ gridColumn: '1 / -1', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div>
          <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>NEW LEAD</div>
          <div style={{ fontWeight: 700, color: 'var(--aw-text-strong)', marginTop: 2 }}>Create a new lead</div>
        </div>
        {initial?.contactId && <span className="ed-pill ed-pill-mute">FROM CONTACT</span>}
      </div>
      <input className="ed-input" placeholder="Lead / service" value={title} onChange={event => setTitle(event.target.value)} />
      <input className="ed-input" placeholder="Contact" value={displayName} onChange={event => setDisplayName(event.target.value)} />
      <input className="ed-input" placeholder="Email" value={email} onChange={event => setEmail(event.target.value)} />
      <input className="ed-input" placeholder="Phone" value={phone} onChange={event => setPhone(event.target.value)} />
      <input className="ed-input" placeholder="Company" value={companyName} onChange={event => setCompanyName(event.target.value)} />
      <select className="ed-input" value={ownerUserId ?? ''} onChange={event => setOwnerUserId(event.target.value)}>
        <option value="">Unassigned</option>
        {owners.map(owner => <option key={owner.id} value={owner.id}>{ownerName(owner)}</option>)}
      </select>
      <input className="ed-input" placeholder="Value" value={value} onChange={event => setValue(event.target.value)} />
      <select className="ed-input" value={stageId} onChange={event => setStageId(event.target.value)}>
        {stages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
      </select>
      <textarea
        className="ed-input"
        style={{ gridColumn: '1 / -1' }}
        value={customFields}
        onChange={event => setCustomFields(event.target.value)}
        rows={3}
        placeholder={'Custom fields: priority: high\nbudget band: 25k'}
      />
      <button className="ed-btn ed-btn-signal" disabled={saving || !canSubmit} onClick={() => void submit()}>Create Lead</button>
      <button className="ed-btn ed-btn-ghost" disabled={saving} onClick={onCancel}>Cancel</button>
    </section>
  )
}

function NewContactForm({
  initial,
  owners,
  mode,
  onSubmit,
  onCancel,
}: {
  initial: ContactDraft | null
  owners: CrmOwner[]
  mode: 'create' | 'edit'
  onSubmit: (input: CrmContactInput) => Promise<void>
  onCancel: () => void
}) {
  const [displayName, setDisplayName] = useState(initial?.displayName ?? '')
  const [email, setEmail] = useState(initial?.email ?? '')
  const [phone, setPhone] = useState(initial?.phone ?? '')
  const [companyName, setCompanyName] = useState(initial?.companyName ?? '')
  const [title, setTitle] = useState(initial?.title ?? '')
  const [ownerUserId, setOwnerUserId] = useState(initial?.ownerUserId ?? '')
  const [customFields, setCustomFields] = useState(customFieldsToDraft(initial?.customFields))
  const [saving, setSaving] = useState(false)

  const submit = async () => {
    setSaving(true)
    try {
      const input: CrmContactInput = {
        displayName,
        email,
        phone,
        title,
        ownerUserId: ownerUserId || null,
        customFields: customFieldsFromDraft(customFields),
      }
      if (mode === 'create' || companyName.trim()) input.companyName = companyName
      await onSubmit(input)
    } finally {
      setSaving(false)
    }
  }

  const submitLabel = mode === 'edit' ? 'Save Contact' : 'Create Contact'

  return (
    <section style={S.formGrid} aria-label={mode === 'edit' ? 'Edit contact form' : 'Create contact form'}>
      <div style={{ gridColumn: '1 / -1' }}>
        <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>
          {mode === 'edit' ? 'EDIT CONTACT' : 'NEW CONTACT'}
        </div>
        <div style={{ fontWeight: 700, color: 'var(--aw-text-strong)', marginTop: 2 }}>
          {mode === 'edit' ? 'Edit contact' : 'Add contact'}
        </div>
      </div>
      <input className="ed-input" placeholder="Contact" value={displayName} onChange={event => setDisplayName(event.target.value)} />
      <input className="ed-input" placeholder="Email" value={email} onChange={event => setEmail(event.target.value)} />
      <input className="ed-input" placeholder="Phone" value={phone} onChange={event => setPhone(event.target.value)} />
      <input className="ed-input" placeholder="Title" value={title} onChange={event => setTitle(event.target.value)} />
      <input className="ed-input" placeholder="Company" value={companyName} onChange={event => setCompanyName(event.target.value)} />
      <select className="ed-input" value={ownerUserId ?? ''} onChange={event => setOwnerUserId(event.target.value)}>
        <option value="">Unassigned</option>
        {owners.map(owner => <option key={owner.id} value={owner.id}>{ownerName(owner)}</option>)}
      </select>
      <textarea
        className="ed-input"
        style={{ gridColumn: '1 / -1' }}
        value={customFields}
        onChange={event => setCustomFields(event.target.value)}
        rows={3}
        placeholder={'Custom fields: lifecycle: active\nsegment: builder'}
      />
      <button className="ed-btn ed-btn-signal" disabled={saving || (!displayName.trim() && !email.trim() && !phone.trim())} onClick={() => void submit()}>{submitLabel}</button>
      <button className="ed-btn ed-btn-ghost" disabled={saving} onClick={onCancel}>Cancel</button>
    </section>
  )
}

function DealDetailPanel({
  deal,
  stages,
  owners,
  canWrite,
  onPatch,
  onCreateActivity,
  activities,
  activitiesLoading,
  activitiesError,
}: {
  deal: CrmDeal
  stages: CrmStage[]
  owners: CrmOwner[]
  canWrite: boolean
  onPatch: (patch: CrmDealPatch) => Promise<void>
  onCreateActivity: (input: CrmActivityInput) => Promise<void>
  activities: CrmActivity[]
  activitiesLoading: boolean
  activitiesError: string | null
}) {
  const [title, setTitle] = useState(deal.title)
  const [value, setValue] = useState(deal.value == null ? '' : String(deal.value))
  const [currency, setCurrency] = useState(deal.currency ?? 'USD')
  const [notes, setNotes] = useState(deal.notes ?? '')
  const [ownerUserId, setOwnerUserId] = useState(deal.ownerUserId ?? '')
  const [customFields, setCustomFields] = useState(customFieldsToDraft(deal.customFields))
  const [activity, setActivity] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setTitle(deal.title)
    setValue(deal.value == null ? '' : String(deal.value))
    setCurrency(deal.currency ?? 'USD')
    setNotes(deal.notes ?? '')
    setOwnerUserId(deal.ownerUserId ?? '')
    setCustomFields(customFieldsToDraft(deal.customFields))
  }, [deal])

  const save = async () => {
    setSaving(true)
    try {
      await onPatch({
        title,
        value: parseMoney(value),
        currency,
        notes,
        ownerUserId: ownerUserId || null,
        customFields: customFieldsFromDraft(customFields),
      })
    } finally {
      setSaving(false)
    }
  }

  const addActivity = async () => {
    const body = activity.trim()
    if (!body) return
    setSaving(true)
    try {
      await onCreateActivity({
        dealId: deal.id,
        type: 'note',
        subject: 'Note',
        body,
      })
      setActivity('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="ed-detail">
      <div className="ed-detail-head">
        <div className="ed-eyebrow">DEAL</div>
        <div className="ed-display-2">{deal.title}</div>
        <div className="ed-meta">{timeAgo(deal.updatedAt)}</div>
      </div>
      <div className="ed-detail-body">
        <dl className="ed-kv">
          <dt>Status</dt>
          <dd><span className={statusClass(deal.status)}>{STATUS_LABELS[deal.status]}</span></dd>
          <dt>Contact</dt>
          <dd>{contactLine(deal)}</dd>
          <dt>Company</dt>
          <dd>{companyLine(deal)}</dd>
          <dt>Owner</dt>
          <dd>{dealOwnerLabel(deal)}</dd>
          <dt>Source</dt>
          <dd><SourceLabel value={deal.source} /></dd>
          <dt>Value</dt>
          <dd>{money(deal.value, deal.currency)}</dd>
          <dt>Custom</dt>
          <dd><CustomFieldsView fields={deal.customFields} /></dd>
        </dl>

        <ActivityFeed
          activities={activities}
          loading={activitiesLoading}
          error={activitiesError}
        />

        {canWrite && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input className="ed-input" value={title} onChange={event => setTitle(event.target.value)} />
            <select className="ed-input" value={deal.stageId} onChange={event => void onPatch({ stageId: event.target.value })}>
              {stages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
            </select>
            <select className="ed-input" value={ownerUserId ?? ''} onChange={event => setOwnerUserId(event.target.value)}>
              <option value="">Unassigned</option>
              {owners.map(owner => <option key={owner.id} value={owner.id}>{ownerName(owner)}</option>)}
            </select>
            <input className="ed-input" value={value} onChange={event => setValue(event.target.value)} placeholder="Value" />
            <input className="ed-input" value={currency} onChange={event => setCurrency(event.target.value)} placeholder="Currency" />
            <textarea className="ed-input" value={notes} onChange={event => setNotes(event.target.value)} rows={5} placeholder="Notes" />
            <textarea className="ed-input" value={customFields} onChange={event => setCustomFields(event.target.value)} rows={4} placeholder={'Custom fields: priority: high\nsource channel: referral'} />
            <button className="ed-btn ed-btn-signal" disabled={saving || !title.trim()} onClick={() => void save()}>Save</button>
            <textarea className="ed-input" value={activity} onChange={event => setActivity(event.target.value)} rows={4} placeholder="Add note" />
            <button className="ed-btn ed-btn-ghost" disabled={saving || !activity.trim()} onClick={() => void addActivity()}>Add Note</button>
          </div>
        )}
      </div>
    </aside>
  )
}

function ContactDetailPanel({
  contact,
  mergeCandidates,
  canWrite,
  onEdit,
  onCreateLead,
  onMerge,
  onCreateActivity,
  activities,
  activitiesLoading,
  activitiesError,
}: {
  contact: CrmContact
  mergeCandidates: CrmContact[]
  canWrite: boolean
  onEdit: (contact: CrmContact) => void
  onCreateLead: (contact: CrmContact) => void
  onMerge: (sourceContactId: string) => Promise<void>
  onCreateActivity: (input: CrmActivityInput) => Promise<void>
  activities: CrmActivity[]
  activitiesLoading: boolean
  activitiesError: string | null
}) {
  const [activity, setActivity] = useState('')
  const [mergeSourceId, setMergeSourceId] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setActivity('')
    setMergeSourceId('')
  }, [contact.id])

  const addActivity = async () => {
    const body = activity.trim()
    if (!body) return
    setSaving(true)
    try {
      await onCreateActivity({
        contactId: contact.id,
        type: 'note',
        subject: 'Note',
        body,
      })
      setActivity('')
    } finally {
      setSaving(false)
    }
  }

  const mergeDuplicate = async () => {
    const sourceContactId = mergeSourceId.trim()
    if (!sourceContactId) return
    setSaving(true)
    try {
      await onMerge(sourceContactId)
      setMergeSourceId('')
    } finally {
      setSaving(false)
    }
  }

  return (
    <aside className="ed-detail">
      <div className="ed-detail-head">
        <div className="ed-eyebrow">CONTACT</div>
        <div className="ed-display-2">{contactName(contact)}</div>
        <div className="ed-meta">{timeAgo(contact.updatedAt)}</div>
      </div>
      <div className="ed-detail-body">
        <dl className="ed-kv">
          <dt>Email</dt>
          <dd>{contact.email ?? '--'}</dd>
          <dt>Phone</dt>
          <dd>{contact.phone ?? '--'}</dd>
          <dt>Title</dt>
          <dd>{contact.title ?? '--'}</dd>
          <dt>Owner</dt>
          <dd>{contactOwnerLabel(contact)}</dd>
          <dt>Source</dt>
          <dd><SourceLabel value={contact.source} /></dd>
          <dt>Custom</dt>
          <dd><CustomFieldsView fields={contact.customFields} /></dd>
        </dl>

        <ActivityFeed
          activities={activities}
          loading={activitiesLoading}
          error={activitiesError}
        />

        {canWrite && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <button className="ed-btn ed-btn-signal" disabled={saving} onClick={() => onEdit(contact)}>Edit Contact</button>
            <button className="ed-btn ed-btn-ghost" disabled={saving} onClick={() => onCreateLead(contact)}>Create Lead</button>
            <textarea className="ed-input" value={activity} onChange={event => setActivity(event.target.value)} rows={4} placeholder="Add contact note" />
            <button className="ed-btn ed-btn-ghost" disabled={saving || !activity.trim()} onClick={() => void addActivity()}>Add Note</button>
            {mergeCandidates.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 4 }}>
                <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>MERGE DUPLICATE</div>
                <select
                  className="ed-input"
                  value={mergeSourceId}
                  onChange={event => setMergeSourceId(event.target.value)}
                >
                  <option value="">Choose duplicate contact</option>
                  {mergeCandidates.map(candidate => (
                    <option key={candidate.id} value={candidate.id}>{mergeCandidateLabel(candidate)}</option>
                  ))}
                </select>
                <button
                  className="ed-btn ed-btn-ghost"
                  disabled={saving || !mergeSourceId}
                  onClick={() => void mergeDuplicate()}
                >
                  Merge Duplicate
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </aside>
  )
}

function ActivityFeed({
  activities,
  loading,
  error,
}: {
  activities: CrmActivity[]
  loading: boolean
  error: string | null
}) {
  if (loading) {
    return <div className="ed-meta">Loading activity...</div>
  }

  if (error) {
    return <div style={{ color: 'var(--aw-status-error)', fontSize: 12 }}>{error}</div>
  }

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="ed-eyebrow" style={{ color: 'var(--aw-text-secondary)' }}>ACTIVITY</div>
      {activities.length === 0 && (
        <div style={{ color: 'var(--aw-text-disabled)', fontSize: 12 }}>No activity yet.</div>
      )}
      {activities.map(activity => (
        <article
          key={activity.id}
          style={{
            border: '1px solid var(--aw-line)',
            borderRadius: 'var(--aw-radius-md)',
            background: 'var(--aw-bg-input)',
            padding: 10,
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
            <strong style={{ color: 'var(--aw-text-strong)', fontSize: 12 }}>{activity.subject}</strong>
            <span className="time">{timeAgo(activity.createdAt)}</span>
          </div>
          {activity.body && (
            <div style={{ marginTop: 6, color: 'var(--aw-text)', fontSize: 12, lineHeight: 1.5, overflowWrap: 'anywhere' }}>
              {activity.body}
            </div>
          )}
        </article>
      ))}
    </section>
  )
}
