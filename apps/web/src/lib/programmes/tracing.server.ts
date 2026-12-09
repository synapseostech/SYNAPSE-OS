import 'server-only'

/**
 * Opens a tracing task when a viral load is 1000 copies/mL or more. A live
 * task for the same client and reason already counts (unique index), so a
 * repeat call is harmless.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function openUnsuppressedTrace(db: any, tenantId: string, patientId: string, userId: string): Promise<void> {
  const { error } = await db.from('programme_tracing_tasks').insert({
    tenant_id: tenantId,
    patient_id: patientId,
    reason: 'unsuppressed_vl',
    note: 'Viral load 1000 copies/mL or more: bring in for enhanced adherence counselling and a repeat viral load in 3 months.',
    created_by: userId,
  })
  if (error && error.code !== '23505') console.error('[programmes] could not open VL tracing task', error.code)
}
