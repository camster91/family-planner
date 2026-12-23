'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Sparkles } from 'lucide-react'
import { useAiAppsText } from '@/i18n/ai-apps'

/**
 * The Allow / Cancel card for connecting an AI app. On either choice the
 * server answers with the address to send the browser back to the AI app.
 */
export default function ConnectAiClient({
  appName,
  everyday = false,
  expired,
  isParent,
}: {
  appName: string | null
  /** Connected from an app directory: everyday tools only. */
  everyday?: boolean
  expired: boolean
  isParent: boolean
}) {
  const text = useAiAppsText()
  const [busy, setBusy] = useState<null | 'allow' | 'deny'>(null)
  const [error, setError] = useState<string | null>(null)
  const app = appName ?? text('thisApp')

  async function decide(decision: 'allow' | 'deny') {
    if (busy) return
    setBusy(decision)
    setError(null)
    try {
      const response = await fetch('/api/mcp/oauth/consent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        cache: 'no-store',
        body: JSON.stringify({ decision }),
      })
      const body = (await response.json().catch(() => null)) as { redirect?: string; error?: string } | null
      if (response.ok && body?.redirect) {
        window.location.assign(body.redirect)
        return
      }
      setError(body?.error ?? text('genericError'))
    } catch {
      setError(text('offlineError'))
    }
    setBusy(null)
  }

  return (
    <main className="mx-auto flex min-h-[70vh] max-w-md flex-col justify-center px-4 py-10">
      <section aria-labelledby="connect-ai-title" className="rounded-3xl border border-[var(--surface-separator)] bg-[var(--surface-elevated,white)] p-6 shadow-sm">
        <div className="mb-4 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--accent-tint)]" aria-hidden="true">
          <Sparkles className="h-6 w-6 text-[var(--accent-text)]" />
        </div>
        {expired ? (
          <>
            <h1 id="connect-ai-title" className="text-title2 font-bold text-label-primary">
              {text('expiredTitle')}
            </h1>
            <p className="mt-2 text-body text-muted-foreground">{text('expiredBody')}</p>
            <Link href="/dashboard" className="btn-secondary mt-6 inline-flex min-h-[44px] items-center">
              {text('backHome')}
            </Link>
          </>
        ) : !isParent ? (
          <>
            <h1 id="connect-ai-title" className="text-title2 font-bold text-label-primary">
              {text('parentOnlyTitle')}
            </h1>
            <p className="mt-2 text-body text-muted-foreground">{text('parentOnlyBody')}</p>
            <button type="button" className="btn-secondary mt-6 min-h-[44px]" disabled={busy !== null} onClick={() => decide('deny')}>
              {text('goBack')}
            </button>
          </>
        ) : (
          <>
            <h1 id="connect-ai-title" className="text-title2 font-bold text-label-primary">
              {text('allowTitle', { app })}
            </h1>
            <p className="mt-2 text-body text-muted-foreground">{text(everyday ? 'allowEverydayBody' : 'allowBody', { app })}</p>
            <ul className="mt-4 list-disc space-y-1 pl-5 text-subhead text-muted-foreground">
              {everyday && <li>{text('pointNoPrivate')}</li>}
              <li>{text('pointActsAsYou')}</li>
              <li>{text('pointNoAccount')}</li>
              <li>{text('pointDisconnect')}</li>
            </ul>
            {error && (
              <p role="alert" className="mt-4 text-sm text-red-700">
                {error}
              </p>
            )}
            <div className="mt-6 flex flex-wrap gap-3">
              <button type="button" className="btn-primary min-h-[44px]" disabled={busy !== null} onClick={() => decide('allow')} data-testid="connect-ai-allow">
                {busy === 'allow' ? text('connecting') : text('allow')}
              </button>
              <button type="button" className="btn-secondary min-h-[44px]" disabled={busy !== null} onClick={() => decide('deny')}>
                {text('cancel')}
              </button>
            </div>
          </>
        )}
      </section>
    </main>
  )
}
