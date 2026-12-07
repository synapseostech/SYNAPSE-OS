import { NextRequest, NextResponse } from 'next/server'
import { guardTotpAttempt, attemptRefusal } from '@synapse/auth/attempt-limit'
import { cookies } from 'next/headers'
import { verifyMfaPendingToken, MFA_PENDING_COOKIE } from '@synapse/auth/mfa'
import { supabaseAdmin } from '@synapse/db/admin'
import { signToken, createSession, verifyTotp, AccountSuspendedError, ACCOUNT_UNAVAILABLE_ERROR } from '@synapse/auth'
import { SESSION_COOKIE, SESSION_DURATION_DAYS } from '@synapse/config/constants'

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const code = typeof body.code === 'string' ? body.code.trim() : ''

  if (!code || code.length !== 6) {
    return NextResponse.json({ error: '6-digit code required' }, { status: 400 })
  }

  const cookieStore  = await cookies()
  const pendingToken = cookieStore.get(MFA_PENDING_COOKIE)?.value

  if (!pendingToken) {
    return NextResponse.json({ error: 'MFA session expired. Please log in again.' }, { status: 401 })
  }

  let userId: string
  let email: string
  try {
    const payload = await verifyMfaPendingToken(pendingToken)
    userId = payload.sub
    email  = payload.email
  } catch {
    return NextResponse.json({ error: 'MFA session invalid. Please log in again.' }, { status: 401 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: enrollment } = await (supabaseAdmin as any)
    .from('mfa_enrollments')
    .select('id, secret')
    .eq('user_id', userId)
    .eq('verified', true)
    .maybeSingle()

  if (!enrollment) {
    return NextResponse.json({ error: 'No verified authenticator found. Set up MFA first.' }, { status: 404 })
  }

  // Five wrong codes per user per 15 minutes, shared across instances.
  const attempt = await guardTotpAttempt(userId, () => verifyTotp(enrollment.secret as string, code), (ok) => ok)
  if (attempt.locked) {
    const refusal = attemptRefusal(attempt.locked)
    return NextResponse.json(refusal.body, { status: refusal.status, headers: refusal.headers })
  }
  if (!attempt.result) {
    return NextResponse.json({ error: 'Incorrect code. Check your authenticator app.' }, { status: 401 })
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (supabaseAdmin as any)
    .from('mfa_enrollments')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', enrollment.id)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const { data: profile } = await (supabaseAdmin as any)
    .from('profiles')
    .select('id, role, tenant_id, synapse_id')
    .eq('id', userId)
    .single()

  if (!profile) {
    return NextResponse.json({ error: 'Account not found.' }, { status: 404 })
  }

  const token = await signToken({
    sub:        profile.id,
    email,
    role:       profile.role,
    tenant_id:  profile.tenant_id ?? '',
    app:        'web',
    synapse_id: profile.synapse_id ?? undefined,
  })

  try {
    await createSession({
      userId:    profile.id,
      token,
      app:       'web',
      ip:        req.headers.get('x-forwarded-for') ?? undefined,
      userAgent: req.headers.get('user-agent') ?? undefined,
    })
  } catch (error) {
    // Suspended between the password step and this step: same response as the login gate.
    if (error instanceof AccountSuspendedError) {
      return NextResponse.json({ error: ACCOUNT_UNAVAILABLE_ERROR, code: 'ACCOUNT_UNAVAILABLE' }, { status: 403 })
    }
    throw error
  }

  const expires = new Date()
  expires.setDate(expires.getDate() + SESSION_DURATION_DAYS)

  // Set cookies directly on the response object — the only reliable pattern
  // in Next.js 15 Route Handlers (cookies().set() does not propagate to NextResponse).
  const response = NextResponse.json({ ok: true })
  response.cookies.delete(MFA_PENDING_COOKIE)
  response.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    expires,
    path:     '/',
  })
  return response
}
