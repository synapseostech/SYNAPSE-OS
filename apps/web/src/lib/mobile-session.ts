/**
 * Issues an APK session once a person is fully authenticated: after a correct
 * email code (otp-verify), or after the password on a phone trusted today
 * (login). Moved out of otp-verify unchanged so both paths issue exactly the
 * same token, session row and user payload.
 */
import { NextRequest, NextResponse } from 'next/server'
import { signToken, createSession, AccountSuspendedError, ACCOUNT_UNAVAILABLE_ERROR } from '@synapse/auth'
import { supabaseAdmin } from '@synapse/db/admin'

export const MOBILE_SESSION_DAYS = 3

export const MOBILE_PROFILE_COLUMNS = `
  id, email, role, tenant_id, synapse_id,
  full_name, first_name, last_name, is_admin, must_change_password,
  email_verified_at, is_deleted, password_changed_at, password_hash
`
// password_hash is read only to fingerprint trusted phones; the response is
// built field by field below and never includes it.

const ROLE_KIND: Record<string, string> = {
  patient: 'patient',
  doctor: 'clinician', nurse: 'nurse', pharmacist: 'pharmacy', pharmacy_admin: 'pharmacy',
  pharmacy_store_manager: 'pharmacy', pharmacy_cashier: 'pharmacy', cashier: 'pharmacy',
  pharmacy_staff: 'pharmacy', pharmacy_ceo: 'pharmacy',
  lab_tech: 'lab', receptionist: 'reception', billing_officer: 'billing',
  admin: 'admin', hospital_admin: 'admin', platform_admin: 'admin',
}

export type MobileSessionProfile = {
  id: string
  role: string | null
  tenant_id: string | null
  synapse_id?: string | null
  full_name?: string | null
  first_name?: string | null
  last_name?: string | null
  is_admin?: boolean | null
  must_change_password?: boolean | null
}

export type MobileWorkspace = { tenantId: string; role?: string | null } | null | undefined

export function mobileSessionScope(profile: MobileSessionProfile, workspace: MobileWorkspace) {
  return {
    role: (workspace?.role || profile.role) ?? '',
    tenantId: workspace?.tenantId ?? (profile.tenant_id ?? ''),
  }
}

export async function issueMobileSession(
  req: NextRequest,
  params: {
    profile: MobileSessionProfile
    email: string
    workspace: MobileWorkspace
    /** Extra fields for the response, e.g. how the sign-in was verified. */
    extra?: Record<string, unknown>
  },
): Promise<NextResponse> {
  const { profile, email, workspace } = params
  const db = supabaseAdmin as any
  const { role: sessionRole, tenantId: sessionTenantId } = mobileSessionScope(profile, workspace)

  const token = await signToken({
    sub: profile.id,
    email,
    role: sessionRole,
    tenant_id: sessionTenantId,
    app: 'mobile',
    synapse_id: profile.synapse_id ?? undefined,
  })

  const expiresAt = new Date()
  expiresAt.setDate(expiresAt.getDate() + MOBILE_SESSION_DAYS)

  try {
    await createSession({
      userId: profile.id,
      token,
      app: 'mobile',
      ip: req.headers.get('x-forwarded-for') ?? undefined,
      userAgent: req.headers.get('user-agent') ?? undefined,
    })
  } catch (error) {
    // Suspended between the password step and this step: same response as the login gate.
    if (error instanceof AccountSuspendedError) {
      return NextResponse.json({ error: ACCOUNT_UNAVAILABLE_ERROR, code: 'ACCOUNT_UNAVAILABLE' }, { status: 403 })
    }
    throw error
  }

  await db.from('profiles').update({ login_attempts: 0 }).eq('id', profile.id)

  const { data: tenant } = await db
    .from('tenants')
    .select('name')
    .eq('id', sessionTenantId || '')
    .maybeSingle()

  const joinedName = [profile.first_name, profile.last_name].filter(Boolean).join(' ')
  const fullName = (profile.full_name as string | null) ?? (joinedName || null)

  return NextResponse.json({
    ...(params.extra ?? {}),
    token,
    expiresAt: expiresAt.toISOString(),
    user: {
      id: profile.id,
      email,
      role: sessionRole,
      fullName,
      synapseId: profile.synapse_id ?? null,
      tenantId: sessionTenantId,
      tenantName: (tenant?.name as string | null) ?? '',
      isAdmin: (profile.is_admin as boolean | null) ?? false,
      mustChangePassword: (profile.must_change_password as boolean | null) ?? false,
      dashboardKind: ROLE_KIND[sessionRole] ?? 'generic',
    },
  })
}
