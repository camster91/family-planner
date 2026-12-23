'use client'

import * as React from 'react'
import { Bot } from 'lucide-react'
import SettingsDisclosure from './SettingsDisclosure'
import SettingsIcon from './SettingsIcon'
import { useHydrated } from '@/components/ui/use-hydrated'
import { useAiAppsText } from '@/i18n/ai-apps'

type Connection = { id: string; appName: string; connectedAt: number; lastUsedAt: number | null }

async function fetchConnections(signal?: AbortSignal): Promise<Connection[]> {
  try {
    const response = await fetch('/api/mcp/connections', { signal, credentials: 'same-origin', cache: 'no-store' })
    const body = (await response.json().catch(() => null)) as { connections?: Connection[] } | null
    return response.ok && Array.isArray(body?.connections) ? body.connections : []
  } catch {
    return []
  }
}

function day(ms: number): string {
  return new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/**
 * Parent-only "AI apps" card: the MCP address to paste into Claude, ChatGPT
 * or another AI app, and the apps this parent has connected, each with
 * Disconnect.
 */
export default function AiAppsSettings() {
  const text = useAiAppsText()
  const [connections, setConnections] = React.useState<Connection[] | null>(null)
  const [error, setError] = React.useState<string | null>(null)
  const [copied, setCopied] = React.useState(false)
  const [busyId, setBusyId] = React.useState<string | null>(null)
  const hydrated = useHydrated()
  const address = hydrated ? `${window.location.origin}/api/mcp` : '/api/mcp'

  const load = React.useCallback(async () => setConnections(await fetchConnections()), [])

  React.useEffect(() => {
    const controller = new AbortController()
    fetchConnections(controller.signal)
      .then((list) => {
        if (!controller.signal.aborted) setConnections(list)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [])

  async function copy() {
    try {
      await navigator.clipboard.writeText(address)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2000)
    } catch {
      setCopied(false)
    }
  }

  async function disconnect(id: string) {
    setBusyId(id)
    setError(null)
    try {
      const response = await fetch('/api/mcp/connections', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ id }),
      })
      if (!response.ok) setError(text('disconnectFailed'))
      await load()
    } catch {
      setError(text('disconnectFailed'))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <SettingsDisclosure
      id="ai-apps"
      title={text('settingsTitle')}
      description={text('settingsDescription')}
      icon={<SettingsIcon icon={Bot} tone="violet" />}
      forceOpen={Boolean(error)}
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="mcp-address" className="mb-2 block text-sm font-medium text-foreground">
            {text('addressLabel')}
          </label>
          <div className="flex flex-wrap gap-2">
            <input id="mcp-address" readOnly value={address} className="input min-h-[44px] flex-1 font-mono text-sm" onFocus={(e) => e.currentTarget.select()} />
            <button type="button" className="btn-secondary min-h-[44px]" onClick={copy} aria-live="polite">
              {copied ? text('copied') : text('copy')}
            </button>
          </div>
        </div>
        <div className="space-y-1 text-sm text-muted-foreground">
          <h3 className="font-medium text-foreground">{text('stepOpen')}</h3>
          <ul className="list-disc space-y-1 pl-5">
            <li>{text('stepClaude')}</li>
            <li>{text('stepChatGpt')}</li>
            <li>{text('stepOther')}</li>
          </ul>
        </div>
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{text('stepPaste')}</span> {text('stepAllow')}
        </p>
        <div>
          <h3 className="text-sm font-semibold text-foreground">{text('connectedHeading')}</h3>
          {connections === null ? (
            <p className="mt-1 text-sm text-muted-foreground">{text('loading')}</p>
          ) : connections.length === 0 ? (
            <p className="mt-1 text-sm text-muted-foreground">{text('none')}</p>
          ) : (
            <ul className="mt-2 divide-y divide-[var(--surface-separator)]" data-testid="ai-apps-list">
              {connections.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span className="text-sm">
                    <span className="font-medium text-foreground">{c.appName}</span>
                    <span className="block text-muted-foreground">
                      {text('connectionDates', { connected: day(c.connectedAt), used: c.lastUsedAt ? day(c.lastUsedAt) : text('notUsedYet') })}
                    </span>
                  </span>
                  <button type="button" className="btn-secondary min-h-[44px]" disabled={busyId === c.id} onClick={() => disconnect(c.id)}>
                    {busyId === c.id ? text('disconnecting') : text('disconnect')}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
      </div>
    </SettingsDisclosure>
  )
}
