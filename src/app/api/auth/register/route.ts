import { getD1Database } from '@/lib/cloudflare/database'
import { createD1Registration, findD1Account, findD1RegistrationInvite } from '@/lib/cloudflare/accounts'
import { randomUUID } from 'node:crypto'
import { PRODUCT_BRAND } from '@/lib/brand'
import { NextRequest, NextResponse } from 'next/server'
import { sendAccountMail } from '@/lib/notification-delivery'
import { escapeHtml } from '@/lib/escape-html'
import { brandedEmailHtml, emailButton } from '@/lib/email-layout'
import { hashPassword } from '@/lib/auth'
import { attachSessionCookie } from '@/lib/api-auth'
import { checkRateLimit } from '@/lib/rate-limit-db'
import { getClientIp } from '@/lib/client-ip'
import { registerSchema } from '@/lib/validations'
import { auditSummary } from '@/lib/household-audit'
import { recordBetaMetric } from '@/lib/beta-metrics'
import { hashInviteToken, normalizeEmail, normalizeInviteToken } from '@/lib/family-invite'
import { deviceClock, deviceError, isSharedDeviceEnabled } from '@/lib/device-http'
import { isPairedDeviceRequest } from '@/lib/device-session'
import { logRouteError, logRouteWarning } from '@/lib/api-error'
import { getRequestId } from '@/lib/request-id'
import { isReservedEmail } from '@/lib/sample-account'

export async function POST(request: NextRequest) {
  const ip = getClientIp(request)

  // Rate limit BEFORE any DB lookup — prevents email enumeration attacks
  const rateCheck = await checkRateLimit(`register:${ip}`, 20, 60 * 60 * 1000)
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { error: 'Too many registration attempts. Please try again later.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil(rateCheck.retryAfterMs / 1000)) } }
    )
  }

  try {
    // Shared tablet (#240, O-13): registration can issue a person session
    // (invite branch), so a paired device is refused exactly like login.
    if (await isPairedDeviceRequest(request, deviceClock.now(), isSharedDeviceEnabled())) {
      return deviceError(409, 'DEVICE_MODE_LOGIN_BLOCKED')
    }

    let body: any
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
    }
    const parsed = registerSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 })
    }

    const email = normalizeEmail(parsed.data.email) ?? parsed.data.email.trim().toLowerCase()
    const { password, name } = parsed.data
    if (isReservedEmail(email)) return NextResponse.json({ error: 'Invalid email format' }, { status: 400 })
    const inviteToken = normalizeInviteToken(parsed.data.inviteToken)

    let invite: { id: string; family_id: string; role: string; email: string; family: { name: string } } | null = null
    if (inviteToken) {
      const found = await findD1RegistrationInvite(await getD1Database(), hashInviteToken(inviteToken))
      if (!found || found.accepted_at || found.expires_at < new Date()) {
        return NextResponse.json({ error: 'Invite not found or expired' }, { status: 400 })
      }
      if (found.email !== email) {
        return NextResponse.json(
          { error: 'This invite was sent to a different email address' },
          { status: 403 }
        )
      }
      invite = found
    }

    const existing = await findD1Account(await getD1Database(), email)
    if (existing) {
      return NextResponse.json({ error: 'Email already registered' }, { status: 409 })
    }

    const hashed = await hashPassword(password)

    const createData: Record<string, unknown> = {
      email,
      password: hashed,
      name,
      role: invite?.role ?? 'parent',
    }
    if (invite) {
      createData.family_id = invite.family_id
    }
    let user
    try {
      user = await createD1Registration(await getD1Database(), {
        userId: randomUUID(), email, passwordHash: hashed, name, now: Date.now(),
        inviteTokenHash: inviteToken ? hashInviteToken(inviteToken) : undefined,
        auditId: randomUUID(),
        auditSummaries: {
          parent: auditSummary.memberJoined(name, 'parent'),
          teen: auditSummary.memberJoined(name, 'teen'),
          child: auditSummary.memberJoined(name, 'child'),
        },
      })
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed: User.email')) {
        return NextResponse.json({ error: 'Email already registered' }, { status: 409 })
      }
      throw error
    }
    if (!user) return NextResponse.json({ error: 'Invite not found or expired' }, { status: 400 })
    if (invite && user.family_id) await recordBetaMetric(user.family_id, 'member_joined')

    if (invite) {
      const { password: _pw, reset_token, reset_token_expires, verify_token, verify_token_expires, token_version, ...safeUser } = user as typeof user & {
        reset_token?: string | null
        reset_token_expires?: Date | null
        verify_token?: string | null
        verify_token_expires?: Date | null
        token_version?: number
      }
      const response = NextResponse.json({
        user: safeUser,
        joinedFamily: true,
        familyName: invite.family.name,
        requiresVerification: false,
      })
      await attachSessionCookie(response, {
        userId: user.id,
        email: user.email,
        role: user.role,
        family_id: user.family_id,
      })
      return response
    }

    // Send verification email (best-effort; never block registration on it)
    try {
      const { createVerificationToken } = await import('@/lib/tokens')
      const verifyToken = await createVerificationToken(user.id)
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'https://family.ashbi.ca'
      const verifyUrl = appUrl + '/verify-email?token=' + verifyToken

      const html = brandedEmailHtml([
        '<h2>Verify Your Email</h2>',
        `<p>Hi ${escapeHtml(name)},</p>`,
        `<p>Welcome to ${escapeHtml(PRODUCT_BRAND.wordmark)}! Please verify your email address to get started.</p>`,
        `<p>${emailButton(verifyUrl, 'Verify Email')}</p>`,
        `<p>Or copy this link: ${escapeHtml(verifyUrl)}</p>`,
        '<p>This link expires in 24 hours. If you did not sign up, you can ignore this email.</p>',
      ].join('\n'))

      try {
        await sendAccountMail('email_verification', {
          to: email,
          subject: `Verify your ${PRODUCT_BRAND.wordmark} email`,
          html,
          text: `Verify your ${PRODUCT_BRAND.wordmark} email: ${verifyUrl} - this link expires in 24 hours.`,
        })
      } catch (e) {
        // Registration must not fail if email delivery fails; surface it in logs.
        logRouteWarning('POST /api/auth/register (verification email)', e, getRequestId(request))
      }
    } catch (e) {
      // Token creation failed (e.g. old deploy without verify_token column)
      // Log but don't fail registration — the user can request a new verify
      // email later via POST /api/auth/resend-verification.
      logRouteWarning('POST /api/auth/register (verification token)', e, getRequestId(request))
    }

    // NOTE: We deliberately do NOT issue a session token here. The user must
    // verify their email first, then log in. See /api/auth/login for the
    // verification gate.

    // Same column allowlist as the invite path — never echo internal auth
    // columns (reset/verify tokens, their expiries, token_version) to the client.
    const { password: _pw, reset_token, reset_token_expires, verify_token, verify_token_expires, token_version, ...safeUser } = user as typeof user & {
      reset_token?: string | null
      reset_token_expires?: Date | null
      verify_token?: string | null
      verify_token_expires?: Date | null
      token_version?: number
    }
    const response = NextResponse.json({
      user: safeUser,
      requiresVerification: true,
    })
    return response
  } catch (error) {
    logRouteError('POST /api/auth/register', error, getRequestId(request))
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
