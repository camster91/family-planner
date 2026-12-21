'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { Users, ArrowRight, Check } from 'lucide-react'
import Link from 'next/link'
import { useTranslation } from '@/i18n'
import { useJoinFamilyText } from '@/i18n/join-family'
import { usePendingFormNavigationController } from '@/components/layout/pending-form-navigation'
import { useFamilyCodeEntryText } from '@/i18n/family-code-entry'
import { clearPendingJoin, joinReturnPath } from '@/lib/pending-join'
import { useClientValue } from '@/components/ui/use-hydrated'

const readLocationSearch = () => window.location.search

export const dynamic = 'force-dynamic'

type EmailInvite = {
  familyName: string
  role: 'parent' | 'teen' | 'child'
  email: string
}

type JoinError = 'invalid' | 'auth' | 'retry' | 'network'
const errorKeys: Record<JoinError, string> = {
  invalid: 'join.invalidCode', auth: 'common.error', retry: 'common.tryAgain', network: 'common.networkError',
}
function refusalKey(status: number): JoinError {
  return status === 404 ? 'invalid' : status === 401 || status === 403 ? 'auth' : 'retry'
}
// When the join itself is refused, the server's reason ("You already belong to
// a family…", "This invite was sent to a different email address") is clearer
// than a generic "Please try again".
type JoinRefusal = JoinError | { raw: string }
function joinRefusal(status: number, data: unknown): JoinRefusal {
  const message = (data as { error?: unknown } | null)?.error
  if ((status === 400 || status === 403) && typeof message === 'string' && message.trim()) return { raw: message }
  return refusalKey(status)
}

export default function JoinFamilyPage() {
  const { t } = useTranslation()
  const text = useJoinFamilyText()
  const codeText = useFamilyCodeEntryText()
  const [code, setCode] = useState('')
  const [token, setToken] = useState<string | null>(null)
  const [emailInvite, setEmailInvite] = useState<EmailInvite | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<JoinRefusal | null>(null)
  const [success, setSuccess] = useState<{ kind: 'email' | 'code'; family: string | null } | null>(null)
  const [familyInfo, setFamilyInfo] = useState<{ name: string; code: string } | null>(null)
  // Code joins only. Nothing is picked for the person: every new account is
  // stored as a parent until it joins, so the account cannot tell a second
  // parent from a child. The Join button waits for this choice.
  const [joinAs, setJoinAs] = useState<'parent' | 'child' | null>(null)
  const [checking, setChecking] = useState(false)
  const lookupGeneration = useRef(0)
  const lookupRequest = useRef<AbortController | null>(null)
  const redirectTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pageGeneration = useRef(0)
  const [loggedIn, setLoggedIn] = useState(false)
  // A code lookup is intentionally session-gated. Keep that result separate
  // from an invalid code so a signed-out person can continue to auth without
  // making the family name lookup public.
  const [signedOutCode, setSignedOutCode] = useState(false)
  // Set once the page is leaving (joined, or sent to log in / register): the
  // join button stays disabled through the success pause until the redirect,
  // so a second tap cannot send a second join.
  const [leaving, setLeaving] = useState(false)
  const submittingRef = useRef(false)
  const [nextNavigation, setNextNavigation] = useState<{ href: string; refresh: boolean } | null>(null)
  const [navigating, setNavigating] = useState(false)
  const navigatingRef = useRef(false)
  const busy = loading || leaving || !!success
  const router = useRouter()
  const { releaseBeforeNavigation } = usePendingFormNavigationController(busy)
  const navigateAfterRelease = useCallback(
    async (href: string, refresh = false) => {
      if (navigatingRef.current) return false
      const own = pageGeneration.current
      navigatingRef.current = true
      setNavigating(true)
      try {
        const allowed = await releaseBeforeNavigation()
        if (own !== pageGeneration.current) return false
        if (!allowed) { setNextNavigation({ href, refresh }); return false }
        router.push(href)
        if (refresh) router.refresh()
        setNextNavigation(null)
        return true
      } catch {
        if (own === pageGeneration.current) setNextNavigation({ href, refresh })
        return false
      } finally {
        navigatingRef.current = false
        if (own === pageGeneration.current) setNavigating(false)
      }
    },
    [releaseBeforeNavigation, router],
  )
  // A lookup changes state only once its request settles (and only while it
  // is the latest), so the page effect can start one for a ?code= link; the
  // "checking" state for that link is set while rendering (below), and
  // checkFamilyCode sets it before a lookup the person asks for.
  const lookUpFamilyCode = useCallback(async (familyCode: string) => {
    const own = ++lookupGeneration.current
    lookupRequest.current?.abort()
    const controller = new AbortController()
    lookupRequest.current = controller
    try {
      const res = await fetch(`/api/family/lookup?code=${encodeURIComponent(familyCode)}`, { cache: 'no-store', signal: controller.signal })
      if (own !== lookupGeneration.current) return
      if (res.status === 401) {
        setSignedOutCode(true)
        return
      }
      const data = await res.json()
      if (own !== lookupGeneration.current) return
      if (!res.ok) { setError(refusalKey(res.status)); return }
      if (!data?.family || typeof data.family.name !== 'string') { setError('retry'); return }
      setFamilyInfo({ name: data.family.name, code: familyCode.trim() })
    } catch {
      if (own === lookupGeneration.current) setError('network')
    } finally {
      if (own === lookupGeneration.current) setChecking(false)
    }
  }, [])
  const startFamilyCodeCheck = () => {
    setChecking(true)
    setFamilyInfo(null)
    setJoinAs(null)
    setSignedOutCode(false)
    setError(null)
  }
  const checkFamilyCode = async (familyCode: string) => {
    if (submittingRef.current) return
    startFamilyCodeCheck()
    await lookUpFamilyCode(familyCode)
  }

  // The invite link's ?token= or ?code=, read on the client only, fills the
  // page once while rendering; the effect below starts its requests.
  const search = useClientValue(readLocationSearch, null)
  const [linkRead, setLinkRead] = useState(false)
  if (search !== null && !linkRead) {
    setLinkRead(true)
    const params = new URLSearchParams(search)
    const urlToken = params.get('token')
    const urlCode = params.get('code')
    if (urlToken) setToken(urlToken)
    else if (urlCode) {
      setCode(urlCode)
      startFamilyCodeCheck()
    }
  }

  useEffect(() => {
    pageGeneration.current++
    let active = true
    const controller = new AbortController()
    const searchParams = new URLSearchParams(readLocationSearch())
    const urlToken = searchParams.get('token')
    const urlCode = searchParams.get('code')
    void fetch('/api/auth/me', { cache: 'no-store', signal: controller.signal })
      .then(async res => ({ ok: res.ok, data: await res.json() }))
      .then(({ ok, data }) => { if (active) setLoggedIn(ok && Boolean(data.user)) })
      .catch(() => { if (active) setLoggedIn(false) })

    if (urlToken) {
      void fetch(`/api/family/invites/preview?token=${encodeURIComponent(urlToken)}`, { cache: 'no-store', signal: controller.signal })
        .then(async res => {
          const data = await res.json()
          if (!active) return
          if (!res.ok) { setError(refusalKey(res.status)); return }
          if (typeof data?.familyName !== 'string' || typeof data.email !== 'string' ||
            !['parent', 'teen', 'child'].includes(data.role)) { setError('retry'); return }
          setEmailInvite(data)
        })
        .catch(() => { if (active) setError('network') })
    } else if (urlCode && !submittingRef.current) {
      void lookUpFamilyCode(urlCode)
    }
    return () => {
      active = false
      pageGeneration.current++
      controller.abort()
      lookupGeneration.current++
      lookupRequest.current?.abort()
      if (redirectTimer.current) clearTimeout(redirectTimer.current)
    }
  }, [lookUpFamilyCode])

  const acceptEmailInvite = async () => {
    if (!token || submittingRef.current) return
    submittingRef.current = true
    const own = pageGeneration.current
    setLoading(true)
    setError(null)
    try {
      const meRes = await fetch('/api/auth/me')
      const meData = await meRes.json()
      if (own !== pageGeneration.current) return
      if (!meRes.ok || !meData.user) {
        setLeaving(true)
        await navigateAfterRelease(`/register?token=${encodeURIComponent(token)}`)
        return
      }
      const joinRes = await fetch('/api/family/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
      })
      const joinData = await joinRes.json()
      if (own !== pageGeneration.current) return
      if (!joinRes.ok) {
        submittingRef.current = false
        setError(joinRefusal(joinRes.status, joinData))
        return
      }
      clearPendingJoin()
      setSuccess({ kind: 'email', family: typeof joinData.familyName === 'string' ? joinData.familyName : emailInvite?.familyName || null })
      redirectTimer.current = setTimeout(() => {
        void navigateAfterRelease('/dashboard', true)
      }, 1500)
    } catch {
      if (own === pageGeneration.current) {
        submittingRef.current = false
        setError('network')
      }
    } finally {
      if (own === pageGeneration.current) setLoading(false)
    }
  }

  const handleJoinFamily = async (e: React.FormEvent) => {
    e.preventDefault()
    if (token) {
      await acceptEmailInvite()
      return
    }
    // One button (Continue): until this exact code is checked, pressing it
    // checks the code; once the family is shown, pressing it joins.
    if (!familyInfo || familyInfo.code !== code.trim()) {
      if (code.trim() && !checking) await checkFamilyCode(code)
      return
    }
    if (!joinAs || submittingRef.current) return
    submittingRef.current = true
    const own = pageGeneration.current
    setLoading(true)
    setError(null)
    try {
      const meRes = await fetch('/api/auth/me')
      const meData = await meRes.json()
      if (own !== pageGeneration.current) return
      if (!meRes.ok || !meData.user) {
        setLeaving(true)
        await navigateAfterRelease(
          `/login?redirect=${encodeURIComponent(`/join?code=${encodeURIComponent(code.trim())}`)}`,
        )
        return
      }
      if (!familyInfo || familyInfo.code !== code.trim()) {
        submittingRef.current = false
        setError('retry')
        return
      }
      const joinRes = await fetch('/api/family/join', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inviteCode: code.trim(), joinAs }),
      })
      const joinData = await joinRes.json()
      if (own !== pageGeneration.current) return
      if (!joinRes.ok) {
        submittingRef.current = false
        setError(joinRefusal(joinRes.status, joinData))
        return
      }
      clearPendingJoin()
      setSuccess({ kind: 'code', family: typeof joinData.familyName === 'string' ? joinData.familyName : familyInfo.name })
      redirectTimer.current = setTimeout(() => {
        void navigateAfterRelease('/dashboard', true)
      }, 2000)
    } catch {
      if (own === pageGeneration.current) {
        submittingRef.current = false
        setError('network')
      }
    } finally {
      if (own === pageGeneration.current) setLoading(false)
    }
  }

  // Retry only the already-selected destination. Joining and its payload are
  // never replayed because history release or router navigation was refused.
  const navigationRecovery = nextNavigation && (
    <div role="status" className="space-y-3 rounded-lg bg-[var(--accent-tint)] p-4">
      <p className="text-sm text-foreground">{text('navigationPaused')}</p>
      <button
        type="button"
        disabled={navigating}
        onClick={() => void navigateAfterRelease(nextNavigation.href, nextNavigation.refresh)}
        className="btn-secondary min-h-[44px] w-full"
      >
        {text(navigating ? 'continuing' : 'continue')}
      </button>
    </div>
  )

  if (token) {
    return (
      <div className="flex flex-1 items-center justify-center px-4 pb-16">
        <div className="max-w-md w-full space-y-6">
          <div className="text-center">
            <div className="flex justify-center mb-6">
              <div className="w-16 h-16 bg-accent-fill rounded-full flex items-center justify-center">
                <Users className="w-8 h-8 text-white" />
              </div>
            </div>
            <h1 className="text-3xl font-bold text-foreground">{text('invited')}</h1>
          </div>
          <div className="card space-y-4">
            {error && (
              <div role="alert" aria-live="assertive" className="bg-[var(--danger-tint)] border border-[var(--danger-tint)] text-danger-text px-4 py-3 rounded-md">{typeof error === 'string' ? t(errorKeys[error]) : error.raw}</div>
            )}
            {success && (
              <div role="status" className="bg-[var(--success-tint)] border border-[var(--success-tint)] text-success-text px-4 py-3 rounded-md">
                <div className="flex items-center">
                  <Check className="w-5 h-5 mr-2" />
                  {text(success.kind === 'email' ? 'joinedEmail' : 'joinedCode', { family: success.family ?? text('fallbackFamily') })}
                </div>
              </div>
            )}
            {navigationRecovery}
            {emailInvite && !success && (
              <>
                <p className="text-foreground">
                  {text('invite', { family: emailInvite.familyName, role: text(emailInvite.role) })}
                </p>
                <p className="text-sm text-muted-foreground">{text('sentTo', { email: emailInvite.email })}</p>
                {loggedIn ? (
                  <button
                    type="button"
                    onClick={acceptEmailInvite}
                    disabled={busy}
                    className="btn-primary w-full py-3 inline-flex items-center justify-center"
                  >
                    {text(busy ? 'joining' : 'joinEmail')}
                    <ArrowRight className="w-5 h-5 ml-2" />
                  </button>
                ) : (
                  <div className="space-y-3">
                    <Link
                      href={`/register?token=${encodeURIComponent(token)}`}
                      className="btn-primary w-full py-3 inline-flex items-center justify-center"
                    >
                      {text('create')}
                    </Link>
                    <Link
                      href={`/login?token=${encodeURIComponent(token)}&redirect=${encodeURIComponent(`/join?token=${token}`)}`}
                      className="btn-secondary w-full py-3 inline-flex items-center justify-center"
                    >
                      {text('existing')}
                    </Link>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="flex flex-1 items-center justify-center px-4 pb-16">
      <div className="max-w-md w-full space-y-8">
        <div className="text-center">
          <div className="flex justify-center mb-6">
            <div className="w-16 h-16 bg-accent-fill rounded-full flex items-center justify-center">
              <Users className="w-8 h-8 text-white" />
            </div>
          </div>
          <h1 className="text-3xl font-bold text-foreground">{text('title')}</h1>
          <p className="mt-2 text-muted-foreground">
            {text('description')}
          </p>
        </div>

        <div className="card">
          <form onSubmit={handleJoinFamily} className="space-y-6">
            {error && (
              <div role="alert" aria-live="assertive" className="bg-[var(--danger-tint)] border border-[var(--danger-tint)] text-danger-text px-4 py-3 rounded-md">
                {typeof error === 'string' ? t(errorKeys[error]) : error.raw}
              </div>
            )}
            {success && (
              <div role="status" className="bg-[var(--success-tint)] border border-[var(--success-tint)] text-success-text px-4 py-3 rounded-md">
                <div className="flex items-center">
                  <Check className="w-5 h-5 mr-2" />
                  {text(success.kind === 'email' ? 'joinedEmail' : 'joinedCode', { family: success.family ?? text('fallbackFamily') })}
                </div>
              </div>
            )}
            {navigationRecovery}
            <div>
              <label htmlFor="code" className="block text-sm font-medium text-foreground mb-2">
                {text('code')}
              </label>
              <div>
                <input
                  id="code"
                  type="text"
                  required
                  value={code}
                  onChange={(e) => {
                    if (submittingRef.current) return
                    lookupGeneration.current++
                    lookupRequest.current?.abort()
                    setChecking(false)
                    setError(null)
                    setCode(e.target.value)
                    setFamilyInfo(null)
                    setJoinAs(null)
                    setSignedOutCode(false)
                  }}
                  className="input-field w-full font-mono tabular-nums tracking-wider"
                  placeholder={text('codeExample')}
                  aria-describedby="code-hint"
                  inputMode="text"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={64}
                  disabled={busy}
                />
              </div>
              <p id="code-hint" className="mt-2 text-sm text-muted-foreground">
                {text('hint')}
              </p>
            </div>
            {familyInfo && familyInfo.code === code.trim() && (
              <div
                role="radiogroup"
                aria-labelledby="join-as-label"
                aria-required="true"
                className="bg-[var(--accent-tint)] border border-[var(--accent-tint-strong)] rounded-lg p-4 space-y-3"
              >
                <div className="font-medium text-foreground">{familyInfo.name}</div>
                <p id="join-as-label" className="text-sm text-primary">{text('ready')}</p>
                {(['parent', 'child'] as const).map(choice => (
                  <label
                    key={choice}
                    className="flex min-h-[44px] cursor-pointer items-start gap-3 rounded-md bg-background p-3"
                  >
                    <input
                      type="radio"
                      name="joinAs"
                      value={choice}
                      checked={joinAs === choice}
                      onChange={() => setJoinAs(choice)}
                      disabled={busy}
                      className="mt-1 h-5 w-5 shrink-0"
                    />
                    <span>
                      <span className="block font-medium text-foreground">
                        {text(choice === 'parent' ? 'joinAsParent' : 'joinAsChild')}
                      </span>
                      <span className="block text-sm text-muted-foreground">
                        {text(choice === 'parent' ? 'joinAsParentHint' : 'joinAsChildHint')}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            )}
            {signedOutCode && (
              <div className="bg-[var(--accent-tint)] border border-[var(--accent-tint-strong)] rounded-lg p-4 space-y-3" role="status">
                <p className="text-sm text-primary">{t('join.signInToContinue')}</p>
                <div className="flex flex-col sm:flex-row gap-2">
                  <Link
                    href={`/login?redirect=${encodeURIComponent(joinReturnPath(code))}`}
                    className="btn-tinted flex-1 justify-center"
                  >
                    {t('join.signInToJoin')}
                  </Link>
                  {/* New here: sign up, confirm the email, sign in, then come back to this code. */}
                  <Link
                    href={`/register?redirect=${encodeURIComponent(joinReturnPath(code))}`}
                    className="btn-secondary flex-1 justify-center"
                  >
                    {codeText('createAccountToJoin')}
                  </Link>
                </div>
              </div>
            )}
            {!signedOutCode && (
              <button
                type="submit"
                disabled={busy || checking || !code.trim() || (!!familyInfo && familyInfo.code === code.trim() && !joinAs)}
                className="btn-primary min-h-[44px] w-full py-3 inline-flex items-center justify-center"
              >
                {busy
                  ? text('joining')
                  : checking
                    ? text('checking')
                    : familyInfo && familyInfo.code === code.trim()
                      ? text('joinNamed', { family: familyInfo.name })
                      : text('continue')}
                <ArrowRight className="w-5 h-5 ml-2" aria-hidden="true" />
              </button>
            )}
          </form>
        </div>
      </div>
    </div>
  )
}
