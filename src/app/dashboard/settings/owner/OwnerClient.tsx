'use client'

import * as React from 'react'
import { errorTextClass, inputClass, labelClass, neutralButtonClass, primaryButtonClass } from '@/components/device/styles'
import { usePlatformAdminText, type PlatformAdminMessage } from '@/i18n/platform-admin'

type ServiceId = 'mailgun' | 'anthropic' | 'google' | 'microsoft' | 'support' | 'chatgpt'
type Settings = {
  services: Record<ServiceId, { state: 'saved' | 'worker' | 'off'; hint: string | null }>
  redirects: { google: string | null; microsoft: string | null }
}
type Sample = { email: string; expiresAt: string } | null
type Failure = { code?: string; options?: string[] }

const CARDS: Array<{ id: ServiceId; fields: Array<{ key: string; label: PlatformAdminMessage; secret?: boolean }> }> = [
  { id: 'mailgun', fields: [{ key: 'MAILGUN_API_KEY', label: 'mailgunKey', secret: true }] },
  { id: 'anthropic', fields: [{ key: 'PLATFORM_ANTHROPIC_API_KEY', label: 'anthropicKey', secret: true }] },
  {
    id: 'google',
    fields: [
      { key: 'GOOGLE_CLIENT_ID', label: 'clientId' },
      { key: 'GOOGLE_CLIENT_SECRET', label: 'clientSecret', secret: true },
    ],
  },
  {
    id: 'microsoft',
    fields: [
      { key: 'MICROSOFT_CLIENT_ID', label: 'clientId' },
      { key: 'MICROSOFT_CLIENT_SECRET', label: 'clientSecret', secret: true },
    ],
  },
  { id: 'support', fields: [{ key: 'SUPPORT_EMAIL', label: 'supportEmail' }] },
  { id: 'chatgpt', fields: [{ key: 'OPENAI_APPS_DOMAIN_CODE', label: 'chatgptCode' }] },
]

const KNOWN_ERRORS = ['BAD_VALUE', 'KEY_REFUSED', 'NO_DOMAIN', 'NO_ANSWER'] as const
const errorKey = (code: string | undefined): PlatformAdminMessage =>
  `error${KNOWN_ERRORS.find((known) => known === code) ?? 'SAVE_FAILED'}`

async function call<T>(path: string, method = 'GET', body?: unknown): Promise<{ data: T | null; failure: Failure }> {
  try {
    const response = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
    })
    const parsed = (await response.json().catch(() => ({}))) as T & Failure
    return response.ok ? { data: parsed, failure: {} } : { data: null, failure: parsed }
  } catch {
    return { data: null, failure: {} }
  }
}

function CopyRow({ label, value }: { label?: string; value: string }) {
  const text = usePlatformAdminText()
  const [copied, setCopied] = React.useState(false)
  return (
    <div className="flex flex-wrap items-center gap-2">
      {label && <span className="w-24 text-sm font-medium text-foreground">{label}</span>}
      <code className="min-w-0 flex-1 break-all rounded-lg bg-[var(--surface-fill)] px-3 py-2 text-sm text-foreground">{value}</code>
      <button
        type="button"
        className={neutralButtonClass}
        aria-label={label ? `${text('copy')}: ${label}` : undefined}
        onClick={() =>
          void navigator.clipboard.writeText(value).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }
      >
        {copied ? text('copied') : text('copy')}
      </button>
    </div>
  )
}

function ServiceCard({
  id,
  fields,
  settings,
  onChange,
}: (typeof CARDS)[number] & { settings: Settings; onChange: (next: Settings) => void }) {
  const text = usePlatformAdminText()
  const [editing, setEditing] = React.useState(false)
  const [values, setValues] = React.useState<Record<string, string>>({})
  const [domains, setDomains] = React.useState<string[] | null>(null)
  const [error, setError] = React.useState<PlatformAdminMessage | null>(null)
  const [busy, setBusy] = React.useState(false)
  const { state, hint } = settings.services[id]
  const redirect = id === 'google' || id === 'microsoft' ? settings.redirects[id] : null
  const open = editing || state === 'off'

  async function send(method: 'PUT' | 'DELETE', extra: Record<string, string> = {}) {
    setBusy(true)
    setError(null)
    const { data, failure } = await call<Settings>('/api/platform/settings', method, { service: id, values: { ...values, ...extra } })
    setBusy(false)
    if (data) {
      setValues({})
      setDomains(null)
      setEditing(false)
      onChange(data)
    } else if (failure.code === 'CHOOSE_DOMAIN' && failure.options) setDomains(failure.options)
    else setError(errorKey(failure.code))
  }

  return (
    <section className="card space-y-4" aria-labelledby={`service-${id}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 id={`service-${id}`} className="text-[17px] font-semibold text-foreground">
          {text(`${id}Title`)}
        </h3>
        <p className="text-sm font-medium text-muted-foreground">
          {text(state === 'saved' ? 'on' : state === 'worker' ? 'onCloudflare' : 'off')}
        </p>
      </div>
      <p className="text-sm text-muted-foreground">{text(`${id}Help`)}</p>
      {redirect && open && <CopyRow value={redirect} />}
      {hint && <p className="break-all text-sm text-foreground">{hint}</p>}
      {open && (
        <form
          className="space-y-4"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault()
            void send('PUT')
          }}
        >
          {fields.map((field) => (
            <div key={field.key}>
              <label htmlFor={field.key} className={labelClass}>
                {text(field.label)}
              </label>
              <input
                id={field.key}
                type={field.secret ? 'password' : 'text'}
                autoComplete={field.secret ? 'new-password' : 'off'}
                spellCheck={false}
                required
                value={values[field.key] ?? ''}
                onChange={(event) => {
                  setValues({ ...values, [field.key]: event.target.value })
                  setDomains(null)
                }}
                className={inputClass}
              />
            </div>
          ))}
          {domains ? (
            <fieldset className="space-y-2">
              <legend className={labelClass}>{text('mailgunChoose')}</legend>
              <div className="flex flex-wrap gap-2">
                {domains.map((domain) => (
                  <button key={domain} type="button" className={neutralButtonClass} disabled={busy} onClick={() => void send('PUT', { MAILGUN_DOMAIN: domain })}>
                    {domain}
                  </button>
                ))}
              </div>
            </fieldset>
          ) : (
            <button type="submit" className={primaryButtonClass} disabled={busy}>
              {busy ? text('working') : text('save')}
            </button>
          )}
        </form>
      )}
      {!open && (
        <div className="flex flex-wrap gap-2">
          <button type="button" className={neutralButtonClass} disabled={busy} onClick={() => setEditing(true)}>
            {text('replace')}
          </button>
          {state === 'saved' && (
            <button type="button" className={neutralButtonClass} disabled={busy} onClick={() => void send('DELETE')}>
              {busy ? text('working') : text('remove')}
            </button>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className={errorTextClass}>
          {text(error)}
        </p>
      )}
    </section>
  )
}

function SampleCard({ initial }: { initial: Sample }) {
  const text = usePlatformAdminText()
  const [sample, setSample] = React.useState(initial)
  const [password, setPassword] = React.useState<string | null>(null)
  const [failed, setFailed] = React.useState(false)
  const [busy, setBusy] = React.useState(false)

  async function send(method: 'POST' | 'DELETE') {
    setBusy(true)
    setFailed(false)
    const { data } = await call<{ sample: Sample; password?: string }>('/api/platform/sample-household', method)
    setBusy(false)
    if (!data) return setFailed(true)
    setSample(data.sample)
    setPassword(data.password ?? null)
  }

  return (
    <section className="card space-y-4" aria-labelledby="sample-family">
      <h2 id="sample-family" className="text-[17px] font-semibold text-foreground">
        {text('sampleHeading')}
      </h2>
      <p className="text-sm text-muted-foreground">{text('sampleHelp')}</p>
      {sample && (
        <p className="text-sm text-foreground">
          {text('sampleUntil', { date: new Date(sample.expiresAt).toLocaleDateString(undefined, { dateStyle: 'long' }) })}
        </p>
      )}
      {sample && password && (
        <div className="space-y-2" role="status">
          <CopyRow label={text('sampleEmail')} value={sample.email} />
          <CopyRow label={text('samplePassword')} value={password} />
          <p className="text-sm font-medium text-foreground">{text('sampleOnce')}</p>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="button" className={sample ? neutralButtonClass : primaryButtonClass} disabled={busy} onClick={() => void send('POST')}>
          {busy ? text('working') : text(sample ? 'sampleAgain' : 'sampleMake')}
        </button>
        {sample && (
          <button type="button" className={neutralButtonClass} disabled={busy} onClick={() => void send('DELETE')}>
            {text('sampleOff')}
          </button>
        )}
      </div>
      {failed && (
        <p role="alert" className={errorTextClass}>
          {text('errorSAVE_FAILED')}
        </p>
      )}
    </section>
  )
}

/** Service keys, the reviewers' sample family and the ChatGPT domain code. */
export default function OwnerClient() {
  const text = usePlatformAdminText()
  const [settings, setSettings] = React.useState<Settings | null>(null)
  const [sample, setSample] = React.useState<Sample | undefined>(undefined)
  const [failed, setFailed] = React.useState(false)

  React.useEffect(() => {
    let live = true
    void Promise.all([call<Settings>('/api/platform/settings'), call<{ sample: Sample }>('/api/platform/sample-household')]).then(
      ([saved, household]) => {
        if (!live) return
        if (!saved.data || !household.data) return setFailed(true)
        setSettings(saved.data)
        setSample(household.data.sample)
      },
    )
    return () => {
      live = false
    }
  }, [])

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div>
        <h1 className="text-large-title text-label-primary">{text('title')}</h1>
        <p className="mt-2 text-muted-foreground">{text('intro')}</p>
      </div>
      {failed ? (
        <p role="alert" className={errorTextClass}>
          {text('errorSAVE_FAILED')}
        </p>
      ) : !settings || sample === undefined ? (
        <p role="status" className="text-sm text-muted-foreground">
          {text('loading')}
        </p>
      ) : (
        <>
          <h2 className="text-title2 font-bold text-label-primary">{text('servicesHeading')}</h2>
          {CARDS.map((card) => (
            <ServiceCard key={card.id} {...card} settings={settings} onChange={setSettings} />
          ))}
          <SampleCard initial={sample} />
        </>
      )}
    </div>
  )
}
