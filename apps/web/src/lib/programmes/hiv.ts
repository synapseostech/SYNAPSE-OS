import { z } from 'zod'

/**
 * HIV care and ART: regimens, viral-load interpretation, when the next viral
 * load is due, and whether a client is keeping appointments.
 *
 * Thresholds follow WHO 2021 and the South African NDoH ART guideline wording:
 *   < 50 copies/mL      suppressed (includes "lower than detectable")
 *   50 – 999            low-level viraemia: step up adherence support, repeat
 *   >= 1000             not suppressed: enhanced adherence counselling, repeat
 * The routine schedule (first at 6 months on ART, again at 12 months, then
 * yearly; 3 months after any result of 50 or more) is the WHO schedule. Each
 * facility's clinicians should confirm it matches the guideline they follow.
 */

export const REGIMENS = [
  { code: 'TDF/3TC/DTG', label: 'TLD: tenofovir + lamivudine + dolutegravir', line: 1 },
  { code: 'TDF/FTC/EFV', label: 'TEE: tenofovir + emtricitabine + efavirenz', line: 1 },
  { code: 'TDF/3TC/EFV', label: 'TLE: tenofovir + lamivudine + efavirenz', line: 1 },
  { code: 'ABC/3TC/DTG', label: 'abacavir + lamivudine + dolutegravir', line: 1 },
  { code: 'ABC/3TC/LPV/r', label: 'abacavir + lamivudine + lopinavir/ritonavir', line: 1 },
  { code: 'AZT/3TC/DTG', label: 'zidovudine + lamivudine + dolutegravir', line: 2 },
  { code: 'AZT/3TC/LPV/r', label: 'zidovudine + lamivudine + lopinavir/ritonavir', line: 2 },
  { code: 'AZT/3TC/ATV/r', label: 'zidovudine + lamivudine + atazanavir/ritonavir', line: 2 },
  { code: 'TDF/3TC/ATV/r', label: 'tenofovir + lamivudine + atazanavir/ritonavir', line: 2 },
  { code: 'DRV/r+DTG', label: 'darunavir/ritonavir + dolutegravir (+ NRTIs per resistance test)', line: 3 },
] as const

export const REGIMEN_CODES = REGIMENS.map((r) => r.code) as [string, ...string[]]

export const ENTRY_POINTS = ['hiv_testing', 'pmtct', 'tb', 'opd', 'inpatient', 'transfer_in', 'community', 'other'] as const
export const ENROLMENT_STATUSES = ['pre_art', 'on_art', 'stopped', 'transferred_out', 'ltfu', 'died'] as const
export const TB_SCREEN_RESULTS = ['no_symptoms', 'symptomatic', 'on_tb_treatment', 'on_tpt'] as const
export const STATUS_LABEL: Record<(typeof ENROLMENT_STATUSES)[number], string> = {
  pre_art: 'Not yet on ART',
  on_art: 'On ART',
  stopped: 'Stopped ART',
  transferred_out: 'Transferred out',
  ltfu: 'Lost to follow-up',
  died: 'Died',
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')
const uuid = z.string().uuid()

export const enrolmentSchema = z
  .object({
    patientId: uuid,
    artNumber: z.string().trim().min(1).max(40).optional(),
    enrolledOn: isoDate,
    hivConfirmedOn: isoDate.optional(),
    entryPoint: z.enum(ENTRY_POINTS),
    whoStage: z.number().int().min(1).max(4).optional(),
    baselineCd4: z.number().int().min(0).max(5000).optional(),
    transferInFrom: z.string().trim().max(200).optional(),
    artStartedOn: isoDate.optional(),
    regimen: z.enum(REGIMEN_CODES).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((v) => !v.artStartedOn || v.regimen, { message: 'Give the regimen the client started on', path: ['regimen'] })
  .refine((v) => v.entryPoint !== 'transfer_in' || v.transferInFrom, { message: 'Name the facility the client came from', path: ['transferInFrom'] })

export const enrolmentPatchSchema = z
  .object({
    artNumber: z.string().trim().min(1).max(40).optional(),
    whoStage: z.number().int().min(1).max(4).optional(),
    status: z.enum(ENROLMENT_STATUSES).optional(),
    statusDate: isoDate.optional(),
    statusReason: z.string().trim().max(500).optional(),
    transferOutTo: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change')
  .refine((v) => !v.status || ['pre_art', 'on_art'].includes(v.status) || v.statusDate, {
    message: 'Give the date of this outcome',
    path: ['statusDate'],
  })
  .refine((v) => v.status !== 'transferred_out' || v.transferOutTo, { message: 'Name the receiving facility', path: ['transferOutTo'] })

export const artVisitSchema = z
  .object({
    visitDate: isoDate,
    weightKg: z.number().min(0.5).max(300).optional(),
    whoStage: z.number().int().min(1).max(4).optional(),
    tbScreen: z.enum(TB_SCREEN_RESULTS),
    adherencePercent: z.number().int().min(0).max(100).optional(),
    regimen: z.enum(REGIMEN_CODES),
    regimenChangeReason: z.string().trim().max(500).optional(),
    daysDispensed: z.number().int().min(0).max(366),
    nextAppointment: isoDate,
    sideEffects: z.string().trim().max(500).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((v) => v.nextAppointment > v.visitDate, { message: 'The next appointment must be after this visit', path: ['nextAppointment'] })

export const viralLoadSchema = z
  .object({
    sampleDate: isoDate,
    resultDate: isoDate.optional(),
    copies: z.number().int().min(0).max(100_000_000).optional(),
    belowDetection: z.boolean().optional(),
    labReference: z.string().trim().max(80).optional(),
  })
  .strict()
  .refine((v) => !(v.copies !== undefined && v.belowDetection), {
    message: 'Give copies/mL or tick "lower than detectable", not both',
    path: ['copies'],
  })
  .refine((v) => !v.resultDate || v.copies !== undefined || v.belowDetection, {
    message: 'A result date needs the result',
    path: ['copies'],
  })
  .refine((v) => !v.resultDate || v.resultDate >= v.sampleDate, { message: 'The result cannot come before the sample', path: ['resultDate'] })

export type ViralLoadBand = 'suppressed' | 'low_level' | 'unsuppressed' | 'pending'

/** Band for one result; `pending` until a number or "lower than detectable" is recorded. */
export function viralLoadBand(copies: number | null | undefined, belowDetection?: boolean | null): ViralLoadBand {
  if (belowDetection) return 'suppressed'
  if (copies === null || copies === undefined) return 'pending'
  if (copies < 50) return 'suppressed'
  if (copies < 1000) return 'low_level'
  return 'unsuppressed'
}

export const BAND_LABEL: Record<ViralLoadBand, string> = {
  suppressed: 'Suppressed (<50)',
  low_level: 'Low-level viraemia (50–999)',
  unsuppressed: 'Not suppressed (≥1000)',
  pending: 'Awaiting result',
}

const DAY = 86_400_000
const toDate = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00Z`)
const fmt = (d: Date) => d.toISOString().slice(0, 10)

function addMonths(iso: string, months: number): string {
  const d = toDate(iso)
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay))
  return fmt(target)
}

export type VlResult = { sample_date: string; copies: number | null; below_detection: boolean | null }

/**
 * When the next viral load is due, or null when the client is not on ART.
 * Results without a value yet (sample sent, result outstanding) count as taken.
 */
export function nextViralLoadDue(artStartedOn: string | null, results: VlResult[]): string | null {
  if (!artStartedOn) return null
  const taken = [...results].sort((a, b) => a.sample_date.localeCompare(b.sample_date))
  const last = taken.at(-1)
  if (!last) return addMonths(artStartedOn, 6)
  const band = viralLoadBand(last.copies, last.below_detection)
  if (band === 'pending') return null
  if (band !== 'suppressed') return addMonths(last.sample_date, 3)
  const monthsOnArtAtLast = (toDate(last.sample_date).getTime() - toDate(artStartedOn).getTime()) / (30.44 * DAY)
  // First suppressed result at about 6 months: the next is at 12 months on ART.
  if (monthsOnArtAtLast < 9) return addMonths(artStartedOn, 12)
  return addMonths(last.sample_date, 12)
}

export type AppointmentState = 'on_time' | 'late' | 'interrupted' | 'ltfu' | 'none'

/**
 * Days since a missed appointment decide the state: late (1–27 days),
 * interruption in treatment (28–89, WHO), lost to follow-up (90+, as
 * TIER.Net counts it).
 */
export function appointmentState(nextAppointment: string | null, today: string): { state: AppointmentState; daysLate: number } {
  if (!nextAppointment) return { state: 'none', daysLate: 0 }
  const daysLate = Math.floor((toDate(today).getTime() - toDate(nextAppointment).getTime()) / DAY)
  if (daysLate <= 0) return { state: 'on_time', daysLate: 0 }
  if (daysLate < 28) return { state: 'late', daysLate }
  if (daysLate < 90) return { state: 'interrupted', daysLate }
  return { state: 'ltfu', daysLate }
}

export type CohortClient = {
  status: (typeof ENROLMENT_STATUSES)[number]
  art_started_on: string | null
  next_appointment: string | null
  last_vl: VlResult | null
  vl_due: string | null
}

/** Cohort numbers for the programme dashboard (one facility). */
export function summariseCohort(clients: CohortClient[], today: string) {
  const onArt = clients.filter((c) => c.status === 'on_art')
  const yearAgo = addMonths(today, -12)
  const eligibleForVl = onArt.filter((c) => c.art_started_on && addMonths(c.art_started_on, 6) <= today)
  const withRecentVl = eligibleForVl.filter((c) => c.last_vl && c.last_vl.sample_date >= yearAgo && viralLoadBand(c.last_vl.copies, c.last_vl.below_detection) !== 'pending')
  const suppressed = withRecentVl.filter((c) => viralLoadBand(c.last_vl!.copies, c.last_vl!.below_detection) === 'suppressed')
  const states = onArt.map((c) => appointmentState(c.next_appointment, today).state)
  const pct = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 1000) / 10)
  return {
    enrolled: clients.length,
    onArt: onArt.length,
    preArt: clients.filter((c) => c.status === 'pre_art').length,
    vlCoverage: pct(withRecentVl.length, eligibleForVl.length),
    vlSuppression: pct(suppressed.length, withRecentVl.length),
    vlDue: onArt.filter((c) => c.vl_due && c.vl_due <= today).length,
    late: states.filter((s) => s === 'late').length,
    interrupted: states.filter((s) => s === 'interrupted').length,
    ltfu: states.filter((s) => s === 'ltfu').length + clients.filter((c) => c.status === 'ltfu').length,
  }
}
