'use server'

import { revalidatePath } from 'next/cache'
import { supabaseAdmin } from '@synapse/db/admin'
import { requirePlatformAccess } from '@/lib/platform/auth'
import { stepUpResult } from '@/lib/platform/step-up'
import { logPlatformEvent } from '../../_lib/platform-data'

type Result = { ok: true; message: string } | { ok: false; error: string; code?: string }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCKED_MODULES = new Set(['core', 'platform'])

/**
 * Sign every staff member of one facility out of every device: their
 * Synapse sessions are deleted, so the next request asks them to sign in
 * again. Use after a suspected account compromise at the facility.
 */
export async function signOutFacilityStaff(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess('user.session.revoke')
  const tenantId = String(formData.get('tenant_id') ?? '')
  const reason = String(formData.get('reason') ?? '').trim().slice(0, 500)
  if (!UUID.test(tenantId)) return { ok: false, error: 'Unknown facility.' }
  if (!reason) return { ok: false, error: 'Give a reason.' }
  const stepUp = await stepUpResult(actor)
  if (stepUp) return stepUp

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const { data: staff, error: staffError } = await db.from('profiles').select('id').eq('tenant_id', tenantId).limit(5000)
  if (staffError) return { ok: false, error: 'Could not list the facility staff.' }
  // Never sign the acting admin out through a facility they also belong to.
  const ids = ((staff ?? []) as Array<{ id: string }>).map((s) => s.id).filter((id) => id !== actor.id)
  if (ids.length === 0) return { ok: true, message: 'This facility has no staff accounts.' }

  let revoked = 0
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await db.from('synapse_sessions').delete().in('user_id', ids.slice(i, i + 200)).select('id')
    if (error) return { ok: false, error: 'Some sessions could not be revoked. Try again.' }
    revoked += (data ?? []).length
  }

  await logPlatformEvent({
    actorId: actor.id,
    action: 'FACILITY_STAFF_SIGNED_OUT',
    entityType: 'tenants',
    entityId: tenantId,
    tenantId,
    metadata: { reason, staff: ids.length, sessions_revoked: revoked },
  })
  revalidatePath(`/platform/tenants/${tenantId}`)
  return { ok: true, message: `${revoked} session${revoked === 1 ? '' : 's'} ended for ${ids.length} staff.` }
}

/**
 * Turn a hospital module on or off for one hospital (hospital_modules, the
 * table the hospital API gates read). The platform may override the
 * subscription check the facility admin is held to; the audit log records it.
 */
export async function setHospitalModule(formData: FormData): Promise<Result> {
  const actor = await requirePlatformAccess('tenant.manage')
  const tenantId = String(formData.get('tenant_id') ?? '')
  const moduleKey = String(formData.get('module_key') ?? '')
  const active = String(formData.get('active') ?? '') === 'true'
  const reason = String(formData.get('reason') ?? '').trim().slice(0, 500)
  if (!UUID.test(tenantId)) return { ok: false, error: 'Unknown facility.' }
  if (!/^[a-z_]{2,40}$/.test(moduleKey) || LOCKED_MODULES.has(moduleKey)) return { ok: false, error: 'This module cannot be changed.' }
  if (!active && !reason) return { ok: false, error: 'Give a reason for turning the module off.' }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const db = supabaseAdmin as any
  const [{ data: tenant }, { data: registry }] = await Promise.all([
    db.from('tenants').select('id, facility_type').eq('id', tenantId).maybeSingle(),
    db.from('platform_billing_config').select('value').eq('key', 'hospital_module_registry').maybeSingle(),
  ])
  if (!tenant) return { ok: false, error: 'Facility not found.' }
  const known = Array.isArray(registry?.value) && (registry.value as Array<{ key?: string }>).some((m) => m.key === moduleKey)
  if (!known) return { ok: false, error: 'Unknown module.' }

  // Hospitals are keyed by their tenant id (hospital_modules.hospital_id = tenant_id).
  const { error } = await db.from('hospital_modules').upsert(
    {
      hospital_id: tenantId,
      tenant_id: tenantId,
      module_key: moduleKey,
      is_active: active,
      activated_at: active ? new Date().toISOString() : null,
    },
    { onConflict: 'hospital_id,module_key' },
  )
  if (error) return { ok: false, error: 'Could not change the module.' }

  await logPlatformEvent({
    actorId: actor.id,
    action: active ? 'HOSPITAL_MODULE_ON' : 'HOSPITAL_MODULE_OFF',
    entityType: 'hospital_modules',
    entityId: tenantId,
    tenantId,
    metadata: { module_key: moduleKey, active, reason: reason || null },
  })
  revalidatePath(`/platform/tenants/${tenantId}`)
  return {
    ok: true,
    message: active ? 'Module on. It works at once.' : 'Module off. Staff lose it within a minute.',
  }
}
