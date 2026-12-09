import { z } from 'zod'

/**
 * Community health: the facility's community health workers (CHWs), their
 * household visits, and tracing: finding clients who missed care (ART
 * appointments, unsuppressed viral loads, mental-health risk) and bringing
 * them back. A tracing outcome of "died" or "transferred out" updates the
 * client's HIV programme status in the same database transaction.
 */

export const TRACING_REASONS = [
  'missed_art_appointment',
  'art_interruption',
  'unsuppressed_vl',
  'mental_health_risk',
  'mental_health_follow_up',
  'referral_follow_up',
  'tb_contact',
  'other',
] as const

export const REASON_LABEL: Record<(typeof TRACING_REASONS)[number], string> = {
  missed_art_appointment: 'Missed ART appointment',
  art_interruption: 'Interrupted ART (28+ days)',
  unsuppressed_vl: 'Viral load not suppressed',
  mental_health_risk: 'Mental-health risk follow-up',
  mental_health_follow_up: 'Mental-health follow-up',
  referral_follow_up: 'Referral follow-up',
  tb_contact: 'TB contact tracing',
  other: 'Other',
}

export const TRACING_OUTCOMES = [
  'returned_to_care',
  'will_return',
  'refused',
  'moved_away',
  'transferred_out',
  'died',
  'not_found',
  'wrong_contact',
] as const

export const OUTCOME_LABEL: Record<(typeof TRACING_OUTCOMES)[number], string> = {
  returned_to_care: 'Back in care',
  will_return: 'Found: promised to return',
  refused: 'Found: refused care',
  moved_away: 'Moved away (no new facility known)',
  transferred_out: 'Now attending another facility',
  died: 'Died',
  not_found: 'Not found',
  wrong_contact: 'Wrong address or phone',
}

export const VISIT_TYPES = ['household', 'art_tracing', 'tb_contact', 'mental_health', 'follow_up', 'anc', 'immunization', 'screening', 'referral_follow_up', 'other'] as const

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')

export const chwSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120),
    phone: z.string().trim().min(6).max(20).regex(/^\+?[0-9 ]+$/, 'Digits only, with an optional leading +'),
    chwCode: z.string().trim().min(1).max(30).optional(),
    area: z.string().trim().max(200).optional(),
    trainingLevel: z.enum(['basic', 'intermediate', 'advanced', 'supervisor']).default('basic'),
  })
  .strict()

export const tracingTaskSchema = z
  .object({
    patientId: z.string().uuid(),
    reason: z.enum(TRACING_REASONS),
    chwId: z.string().uuid().optional(),
    dueOn: isoDate.optional(),
    note: z.string().trim().max(1000).optional(),
  })
  .strict()

export const tracingUpdateSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('assign'), chwId: z.string().uuid() }).strict(),
  z
    .object({
      kind: z.literal('outcome'),
      outcome: z.enum(TRACING_OUTCOMES),
      outcomeOn: isoDate,
      note: z.string().trim().max(1000).optional(),
      transferredTo: z.string().trim().max(200).optional(),
    })
    .strict()
    .refine((v) => v.outcome !== 'transferred_out' || v.transferredTo, { message: 'Name the facility', path: ['transferredTo'] }),
  z.object({ kind: z.literal('cancel'), note: z.string().trim().min(3).max(1000) }).strict(),
])

export const visitSchema = z
  .object({
    chwId: z.string().uuid(),
    patientId: z.string().uuid().optional(),
    tracingTaskId: z.string().uuid().optional(),
    visitDate: isoDate,
    visitType: z.enum(VISIT_TYPES),
    outcome: z.enum(['completed', 'no_show', 'refused', 'referred', 'deceased']),
    area: z.string().trim().max(200).optional(),
    findings: z.string().trim().max(2000).optional(),
    actionsTaken: z.string().trim().max(2000).optional(),
    referralReason: z.string().trim().max(500).optional(),
    followUpDate: isoDate.optional(),
  })
  .strict()
  .refine((v) => v.outcome !== 'referred' || v.referralReason, { message: 'Say why the client was referred', path: ['referralReason'] })
  .refine((v) => !v.tracingTaskId || v.patientId, { message: 'A tracing visit needs the client', path: ['patientId'] })

/** Tracing outcomes that close the task. "Will return" stays open until the client is seen. */
export function outcomeClosesTask(outcome: (typeof TRACING_OUTCOMES)[number]): boolean {
  return outcome !== 'will_return' && outcome !== 'not_found' && outcome !== 'wrong_contact'
}
