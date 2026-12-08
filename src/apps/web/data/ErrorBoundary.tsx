import React from 'react'

interface State { error: Error | null }

// Single-purpose boundary for the /data page. Without this, any throw in
// DataBrowser blanks the whole route — which is what bit us on first deploy
// when the meta realtime payload shape didn't match the typed interface.
export class DataErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: { componentStack?: string }) {
    console.error('[data] component crashed', error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <div className="ed-page">
          <div className="ed-empty">
            <div className="ed-eyebrow">runtime error</div>
            <div className="title">data browser crashed</div>
            <pre style={{
              fontFamily: 'var(--op-mono)',
              fontSize: 11,
              color: 'var(--op-fg-2)',
              background: 'var(--op-bg-1)',
              border: '1px solid var(--op-line)',
              padding: 12,
              marginTop: 12,
              maxWidth: 720,
              whiteSpace: 'pre-wrap',
              textAlign: 'left',
            }}>
              {this.state.error.message}
              {this.state.error.stack && `\n\n${this.state.error.stack.slice(0, 800)}`}
            </pre>
            <button
              className="ed-btn"
              onClick={() => this.setState({ error: null })}
              style={{ marginTop: 16 }}
            >
              Try again
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}
