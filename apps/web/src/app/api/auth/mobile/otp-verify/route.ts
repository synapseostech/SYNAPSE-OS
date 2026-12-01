import { NextRequest, NextResponse } from 'next/server'
import { verifyOTP, listProfileWorkspaces, pickWorkspace } from '@synapse/auth'
import { supabaseAdmin } from '@synapse/db/admin'
import { issueMobileSession, mobileSessionScope, MOBILE_PROFILE_COLUMNS } from '../../../../../lib/mobile-session'
import { hashDeviceSecret, passwordFingerprint, trustDevice } from '../../../../../lib/mobile-trusted-device'

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}))
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  const otp = typeof body.otp === 'string' ? body.otp.trim() : ''

  if (!email || !otp || otp.length !== 6) {
    return NextResponse.json({ error: 'email and 6-digit otp required' }, { status: 400 })
  }

  const result = await verifyOTP({ target: email, otp })
  if (!result.valid) {
    const messages: Record<string, string> = {
      NOT_FOUND: 'No active verification found. Request a new code.',
      EXPIRED: 'Code has expired. Request a new code.',
      INVALID: 'Incorrect code. Please try again.',
      TOO_MANY_ATTEMPTS: 'Too many incorrect attempts. Request a new code.',
    }
    return NextResponse.json(
      { error: messages[result.error ?? 'INVALID'] ?? 'Verification failed.' },
      { status: result.error === 'TOO_MANY_ATTEMPTS' ? 429 : 401 }
    )
  }

  const db = supabaseAdmin as any
  const { data: profile, error: profileErr } = await db
    .from('profiles')
    .select(MOBILE_PROFILE_COLUMNS)
    .eq('email', email)
    .single()

  if (profileErr || !profile) {
    return NextResponse.json({ error: 'Account not found.' }, { status: 404 })
  }

  // The facility chosen at the password step, echoed back by the app. The code
  // is already spent, so a workspace that no longer resolves refuses the
  // session rather than asking for a choice that would need a new code.
  const workspaces = await listProfileWorkspaces(profile)
  const requestedTenantId = typeof body.tenantId === 'string' ? body.tenantId.trim() : ''
  const workspace = pickWorkspace(workspaces, requestedTenantId)

  if (requestedTenantId && !workspace) {
    return NextResponse.json(
      { error: 'Your access to that facility has changed. Sign in again.', code: 'NO_WORKSPACE' },
      { status: 403 },
    )
  }
  if (!workspace && workspaces.length > 1) {
    return NextResponse.json(
      { error: 'Sign in again and choose the facility you are signing into.', code: 'CHOOSE_WORKSPACE' },
      { status: 403 },
    )
  }

  const response = await issueMobileSession(req, { profile, email, workspace })

  // A correct code trusts this phone for the rest of the Kampala day, so the
  // next sign-in on it today needs only the password (see login/route.ts).
  const deviceHash = hashDeviceSecret(body.deviceSecret)
  const { tenantId: sessionTenantId } = mobileSessionScope(profile, workspace)
  if (response.ok && deviceHash && sessionTenantId) {
    await trustDevice(db, {
      profileId: profile.id,
      tenantId: sessionTenantId,
      deviceHash,
      now: new Date(),
      userAgent: req.headers.get('user-agent'),
      passwordFingerprint: passwordFingerprint(profile.password_hash),
    })
  }

  return response
}
