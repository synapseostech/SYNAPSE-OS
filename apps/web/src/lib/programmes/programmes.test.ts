import { describe, expect, it } from 'vitest'
import {
  appointmentState, artVisitSchema, enrolmentPatchSchema, enrolmentSchema, nextViralLoadDue, summariseCohort, viralLoadBand, viralLoadSchema,
} from './hiv'
import { assessmentSchema, scoreAssessment, suggestedAction } from './mental-health'
import { outcomeClosesTask, tracingUpdateSchema, visitSchema } from './community'

const P = '0a000000-0000-4000-8000-000000000001'

describe('viral load', () => {
  it('bands results at 50 and 1000 copies/mL', () => {
    expect(viralLoadBand(null, true)).toBe('suppressed')
    expect(viralLoadBand(0)).toBe('suppressed')
    expect(viralLoadBand(49)).toBe('suppressed')
    expect(viralLoadBand(50)).toBe('low_level')
    expect(viralLoadBand(999)).toBe('low_level')
    expect(viralLoadBand(1000)).toBe('unsuppressed')
    expect(viralLoadBand(null)).toBe('pending')
  })

  it('schedules the first at 6 months, then 12 months, then yearly', () => {
    expect(nextViralLoadDue(null, [])).toBeNull()
    expect(nextViralLoadDue('2026-01-15', [])).toBe('2026-07-15')
    expect(nextViralLoadDue('2026-01-15', [{ sample_date: '2026-07-20', copies: 20, below_detection: false }])).toBe('2027-01-15')
    expect(nextViralLoadDue('2025-01-15', [{ sample_date: '2026-01-20', copies: null, below_detection: true }])).toBe('2027-01-20')
  })

  it('repeats 3 months after a result of 50 or more, and waits while a result is outstanding', () => {
    expect(nextViralLoadDue('2025-01-15', [{ sample_date: '2026-03-31', copies: 400, below_detection: false }])).toBe('2026-06-30')
    expect(nextViralLoadDue('2025-01-15', [{ sample_date: '2026-03-01', copies: 15000, below_detection: false }])).toBe('2026-06-01')
    expect(nextViralLoadDue('2025-01-15', [{ sample_date: '2026-03-01', copies: null, below_detection: false }])).toBeNull()
  })

  it('takes copies or "lower than detectable", not both, and no result date without a result', () => {
    expect(viralLoadSchema.safeParse({ sampleDate: '2026-03-01' }).success).toBe(true)
    expect(viralLoadSchema.safeParse({ sampleDate: '2026-03-01', copies: 40, belowDetection: true }).success).toBe(false)
    expect(viralLoadSchema.safeParse({ sampleDate: '2026-03-01', resultDate: '2026-03-08' }).success).toBe(false)
    expect(viralLoadSchema.safeParse({ sampleDate: '2026-03-01', resultDate: '2026-02-08', copies: 40 }).success).toBe(false)
  })
})

describe('appointments', () => {
  it('separates late, interrupted (28+) and lost to follow-up (90+)', () => {
    expect(appointmentState(null, '2026-03-01').state).toBe('none')
    expect(appointmentState('2026-03-01', '2026-03-01').state).toBe('on_time')
    expect(appointmentState('2026-03-01', '2026-03-28')).toEqual({ state: 'late', daysLate: 27 })
    expect(appointmentState('2026-03-01', '2026-03-29')).toEqual({ state: 'interrupted', daysLate: 28 })
    expect(appointmentState('2026-03-01', '2026-05-30')).toEqual({ state: 'ltfu', daysLate: 90 })
  })

  it('a visit needs a TB screen, a regimen and a later next appointment', () => {
    const ok = { visitDate: '2026-03-01', tbScreen: 'no_symptoms', regimen: 'TDF/3TC/DTG', daysDispensed: 90, nextAppointment: '2026-05-30' }
    expect(artVisitSchema.safeParse(ok).success).toBe(true)
    expect(artVisitSchema.safeParse({ ...ok, nextAppointment: '2026-03-01' }).success).toBe(false)
    expect(artVisitSchema.safeParse({ ...ok, regimen: 'made-up' }).success).toBe(false)
    expect(artVisitSchema.safeParse({ ...ok, tenantId: P }).success).toBe(false)
  })
})

describe('enrolment', () => {
  const ok = { patientId: P, enrolledOn: '2026-01-10', entryPoint: 'hiv_testing' }
  it('starting ART needs a regimen; a transfer-in needs its origin', () => {
    expect(enrolmentSchema.safeParse(ok).success).toBe(true)
    expect(enrolmentSchema.safeParse({ ...ok, artStartedOn: '2026-01-10' }).success).toBe(false)
    expect(enrolmentSchema.safeParse({ ...ok, artStartedOn: '2026-01-10', regimen: 'TDF/3TC/DTG' }).success).toBe(true)
    expect(enrolmentSchema.safeParse({ ...ok, entryPoint: 'transfer_in' }).success).toBe(false)
  })
  it('an outcome needs its date, and a transfer out its destination', () => {
    expect(enrolmentPatchSchema.safeParse({ status: 'died' }).success).toBe(false)
    expect(enrolmentPatchSchema.safeParse({ status: 'died', statusDate: '2026-02-01' }).success).toBe(true)
    expect(enrolmentPatchSchema.safeParse({ status: 'transferred_out', statusDate: '2026-02-01' }).success).toBe(false)
    expect(enrolmentPatchSchema.safeParse({}).success).toBe(false)
  })
})

describe('cohort', () => {
  it('counts coverage and suppression among clients on ART for 6+ months', () => {
    const today = '2026-12-01'
    const s = summariseCohort(
      [
        { status: 'on_art', art_started_on: '2025-01-01', next_appointment: '2026-12-20', last_vl: { sample_date: '2026-06-01', copies: 20, below_detection: false }, vl_due: '2027-06-01' },
        { status: 'on_art', art_started_on: '2025-01-01', next_appointment: '2026-11-20', last_vl: { sample_date: '2026-06-01', copies: 5000, below_detection: false }, vl_due: '2026-09-01' },
        { status: 'on_art', art_started_on: '2025-01-01', next_appointment: '2026-08-01', last_vl: null, vl_due: '2025-07-01' },
        { status: 'on_art', art_started_on: '2026-10-01', next_appointment: '2026-10-25', last_vl: null, vl_due: '2027-04-01' },
        { status: 'pre_art', art_started_on: null, next_appointment: null, last_vl: null, vl_due: null },
        { status: 'died', art_started_on: '2024-01-01', next_appointment: null, last_vl: null, vl_due: null },
      ],
      today,
    )
    expect(s).toMatchObject({ enrolled: 6, onArt: 4, preArt: 1, vlCoverage: 66.7, vlSuppression: 50, vlDue: 2, late: 1, interrupted: 1, ltfu: 1 })
  })
})

describe('mental health', () => {
  it('scores PHQ-9 into bands and flags any answer on item 9', () => {
    expect(scoreAssessment('phq9', [0, 0, 0, 0, 0, 0, 0, 0, 0])).toMatchObject({ total: 0, band: 'minimal', selfHarmRisk: false })
    expect(scoreAssessment('phq9', [1, 1, 1, 1, 1, 0, 0, 0, 0])).toMatchObject({ total: 5, band: 'mild' })
    expect(scoreAssessment('phq9', [3, 3, 3, 3, 3, 3, 2, 0, 0]).band).toBe('severe')
    expect(scoreAssessment('phq9', [0, 0, 0, 0, 0, 0, 0, 0, 1])).toMatchObject({ total: 1, selfHarmRisk: true })
    expect(suggestedAction('phq9', scoreAssessment('phq9', [0, 0, 0, 0, 0, 0, 0, 0, 1]))).toMatch(/safety plan/)
  })

  it('scores GAD-7 and never flags self-harm from it', () => {
    expect(scoreAssessment('gad7', [3, 3, 3, 3, 3, 0, 0])).toMatchObject({ total: 15, band: 'severe', selfHarmRisk: false })
    expect(scoreAssessment('gad7', [2, 2, 2, 2, 2, 0, 0]).band).toBe('moderate')
  })

  it('refuses short, long or out-of-range answers', () => {
    expect(() => scoreAssessment('phq9', [0, 0])).toThrow('INVALID_ANSWERS')
    expect(() => scoreAssessment('gad7', [4, 0, 0, 0, 0, 0, 0])).toThrow('INVALID_ANSWERS')
    expect(assessmentSchema.safeParse({ patientId: P, instrument: 'gad7', answers: [0, 0, 0, 0, 0, 0, 0, 0, 0], assessedOn: '2026-03-01' }).success).toBe(false)
    expect(assessmentSchema.safeParse({ patientId: P, instrument: 'gad7', answers: [0, 0, 0, 0, 0, 0, 0], assessedOn: '2026-03-01' }).success).toBe(true)
  })
})

describe('community tracing', () => {
  it('only a definite outcome closes the task', () => {
    expect(outcomeClosesTask('returned_to_care')).toBe(true)
    expect(outcomeClosesTask('died')).toBe(true)
    expect(outcomeClosesTask('will_return')).toBe(false)
    expect(outcomeClosesTask('not_found')).toBe(false)
  })
  it('a transfer needs the facility; a referral needs its reason', () => {
    expect(tracingUpdateSchema.safeParse({ kind: 'outcome', outcome: 'transferred_out', outcomeOn: '2026-03-01' }).success).toBe(false)
    expect(tracingUpdateSchema.safeParse({ kind: 'outcome', outcome: 'transferred_out', outcomeOn: '2026-03-01', transferredTo: 'Motherwell CHC' }).success).toBe(true)
    expect(visitSchema.safeParse({ chwId: P, visitDate: '2026-03-01', visitType: 'household', outcome: 'referred' }).success).toBe(false)
  })
})
