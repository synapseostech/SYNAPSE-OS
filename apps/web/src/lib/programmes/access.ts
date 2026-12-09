import 'server-only'

import { NextResponse } from 'next/server'
import type { ZodError } from 'zod'
import { gateHospitalModule, isContextError, requireHospitalCapability, type HospitalContext } from '../hospital-shared'
import { requireHospitalStaffContext } from '../hospital-dept'

export type ProgrammeModule = 'hiv_art' | 'mental_health' | 'community_health'

/**
 * Every programme route starts here: signed-in staff (tenant from the server
 * profile, never the request), the role capability, then the facility's
 * module switch. Returns the context, or the response to send.
 */
export async function programmeAccess(
  moduleKey: ProgrammeModule,
  capability: { module: string; resource: string; action: string },
): Promise<HospitalContext | NextResponse> {
  const ctx = await requireHospitalStaffContext()
  if (isContextError(ctx)) return ctx
  const denied = await requireHospitalCapability(ctx, capability.resource, capability.action, capability.module)
  if (denied) return denied
  const off = await gateHospitalModule(ctx.tenantId, ctx.hospitalId, moduleKey)
  if (off) return off
  return ctx
}

export { isContextError }

export function invalid(error: ZodError): NextResponse {
  const issue = error.issues[0]
  return NextResponse.json(
    { error: issue?.message ?? 'Invalid request', field: issue?.path?.join('.') || undefined },
    { status: 400 },
  )
}

export async function readJson(req: Request): Promise<unknown> {
  return req.json().catch(() => null)
}

export function dbError(error: { code?: string; message?: string }, conflict = 'This already exists.'): NextResponse {
  if (error.code === '23505') return NextResponse.json({ error: conflict }, { status: 409 })
  if (error.code === '23514' || error.code === '23502') return NextResponse.json({ error: 'Some details are not valid.' }, { status: 400 })
  console.error('[programmes] database error', error.code, error.message)
  return NextResponse.json({ error: 'Could not save. Try again.' }, { status: 500 })
}

/** Today in the facility's day (Africa/Johannesburg and Africa/Kampala are within an hour). */
export function todayIso(now = new Date()): string {
  return new Date(now.getTime() + 2 * 3600_000).toISOString().slice(0, 10)
}
