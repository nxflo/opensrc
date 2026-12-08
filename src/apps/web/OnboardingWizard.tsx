import { useState } from 'react'
import { BrandName } from './components/BrandName.js'

interface Props {
  displayName: string
  onComplete(): void
}

const CSRF_HEADER = 'X-NXFLO-CSRF'
const CSRF_VALUE = '1'

const VOICE_OPTIONS = ['Professional', 'Conversational', 'Bold', 'Playful', 'Authoritative']
const CHANNEL_OPTIONS = [
  { id: 'social', label: 'Social Media' },
  { id: 'email', label: 'Email' },
  { id: 'paid_ads', label: 'Paid Ads' },
  { id: 'seo', label: 'SEO / Content' },
  { id: 'video', label: 'Video' },
  { id: 'pr', label: 'PR / Press' },
]

export function OnboardingWizard({ displayName, onComplete }: Props) {
  const [step, setStep] = useState(0)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')

  const [brandName, setBrandName] = useState('')
  const [industry, setIndustry] = useState('')
  const [audience, setAudience] = useState('')
  const [voice, setVoice] = useState('Professional')
  const [voiceNotes, setVoiceNotes] = useState('')
  const [goals, setGoals] = useState<string[]>([])
  const [competitors, setCompetitors] = useState('')

  function toggleGoal(id: string) {
    setGoals(prev => prev.includes(id) ? prev.filter(g => g !== id) : [...prev, id])
  }

  const steps = [
    {
      title: 'Your brand',
      valid: brandName.trim().length > 0,
      content: (
        <div className="wizard-fields">
          <label className="wizard-label">Brand name</label>
          <input className="wizard-input" value={brandName} onChange={e => setBrandName(e.target.value)} placeholder="e.g. Acme Co" autoFocus />
          <label className="wizard-label" style={{ marginTop: 14 }}>Industry</label>
          <input className="wizard-input" value={industry} onChange={e => setIndustry(e.target.value)} placeholder="e.g. SaaS, Real Estate, Healthcare" />
        </div>
      ),
    },
    {
      title: 'Target audience',
      valid: audience.trim().length > 0,
      content: (
        <div className="wizard-fields">
          <label className="wizard-label">Who are your customers?</label>
          <textarea
            className="wizard-textarea"
            value={audience}
            onChange={e => setAudience(e.target.value)}
            placeholder="Describe your ideal customer — their role, pain points, demographics, what they care about…"
            rows={5}
            autoFocus
          />
        </div>
      ),
    },
    {
      title: 'Voice & tone',
      valid: true,
      content: (
        <div className="wizard-fields">
          <label className="wizard-label">Brand voice</label>
          <div className="wizard-pills">
            {VOICE_OPTIONS.map(v => (
              <button
                key={v}
                className={`wizard-pill ${voice === v ? 'active' : ''}`}
                onClick={() => setVoice(v)}
                type="button"
              >{v}</button>
            ))}
          </div>
          <label className="wizard-label" style={{ marginTop: 14 }}>Additional notes <span style={{ color: 'var(--text-dim)' }}>(optional)</span></label>
          <textarea
            className="wizard-textarea"
            value={voiceNotes}
            onChange={e => setVoiceNotes(e.target.value)}
            placeholder="Anything specific about how you communicate — words to avoid, examples, writing style…"
            rows={3}
          />
        </div>
      ),
    },
    {
      title: 'Goals & channels',
      valid: goals.length > 0,
      content: (
        <div className="wizard-fields">
          <label className="wizard-label">Where do you market? <span style={{ color: 'var(--text-dim)' }}>(select all that apply)</span></label>
          <div className="wizard-checkboxes">
            {CHANNEL_OPTIONS.map(c => (
              <label key={c.id} className={`wizard-checkbox ${goals.includes(c.id) ? 'active' : ''}`}>
                <input type="checkbox" checked={goals.includes(c.id)} onChange={() => toggleGoal(c.id)} />
                {c.label}
              </label>
            ))}
          </div>
        </div>
      ),
    },
    {
      title: 'Competitors',
      valid: true,
      content: (
        <div className="wizard-fields">
          <label className="wizard-label">Who are your main competitors? <span style={{ color: 'var(--text-dim)' }}>(optional)</span></label>
          <textarea
            className="wizard-textarea"
            value={competitors}
            onChange={e => setCompetitors(e.target.value)}
            placeholder="List competitors and any notes on how you differentiate from them…"
            rows={4}
            autoFocus
          />
        </div>
      ),
    },
  ]

  async function handleFinish() {
    setSubmitting(true)
    setError('')
    try {
      const res = await fetch('/api/workspace/onboard', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [CSRF_HEADER]: CSRF_VALUE,
        },
        body: JSON.stringify({ brandName, industry, audience, voice, voiceNotes, goals, competitors }),
        signal: AbortSignal.timeout(15_000),
      })
      if (res.ok) {
        onComplete()
      } else {
        setError('Something went wrong. Try again.')
        setSubmitting(false)
      }
    } catch {
      setError('Could not reach server. Check your connection and try again.')
      setSubmitting(false)
    }
  }

  const current = steps[step]
  const isLast = step === steps.length - 1

  return (
    <div className="wizard-screen">
      <div className="wizard-card">
        <div className="wizard-header">
          <div className="wizard-brand"><span className="brand-wordmark">nxflo</span><span style={{ color: 'var(--accent)' }}>.ai</span> <span>/ <BrandName value={displayName} /></span></div>
          <div className="wizard-progress">
            {steps.map((_, i) => (
              <div key={i} className={`wizard-dot ${i <= step ? 'active' : ''}`} />
            ))}
          </div>
        </div>

        <div className="wizard-title">{current.title}</div>
        <div className="wizard-body">{current.content}</div>

        {error && <p className="login-error">{error}</p>}

        <div className="wizard-actions">
          {step > 0 && (
            <button className="btn" onClick={() => setStep(s => s - 1)} disabled={submitting}>Back</button>
          )}
          {isLast ? (
            <button className="send-btn" style={{ marginLeft: 'auto' }} onClick={handleFinish} disabled={submitting}>
              {submitting ? 'Saving…' : 'Finish setup →'}
            </button>
          ) : (
            <button
              className="send-btn"
              style={{ marginLeft: 'auto' }}
              disabled={!current.valid}
              onClick={() => setStep(s => s + 1)}
            >Next →</button>
          )}
        </div>
      </div>
    </div>
  )
}
