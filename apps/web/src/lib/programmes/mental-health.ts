import { z } from 'zod'

/**
 * Mental-health screening: PHQ-9 (depression) and GAD-7 (anxiety).
 * Scores are always computed here, on the server, from the item answers;
 * a client-sent total is never trusted. Any answer above 0 on PHQ-9 item 9
 * ("thoughts that you would be better off dead, or of hurting yourself")
 * opens a risk alert that a clinician must review the same day.
 */

export const INSTRUMENTS = {
  phq9: {
    label: 'PHQ-9 (depression)',
    items: [
      'Little interest or pleasure in doing things',
      'Feeling down, depressed, or hopeless',
      'Trouble falling or staying asleep, or sleeping too much',
      'Feeling tired or having little energy',
      'Poor appetite or overeating',
      'Feeling bad about yourself, or that you are a failure or have let yourself or your family down',
      'Trouble concentrating on things, such as reading the newspaper or watching television',
      'Moving or speaking so slowly that other people could have noticed, or the opposite: being so fidgety or restless that you have been moving around a lot more than usual',
      'Thoughts that you would be better off dead, or of hurting yourself in some way',
    ],
    bands: [
      { min: 0, band: 'minimal', label: 'Minimal (0–4)' },
      { min: 5, band: 'mild', label: 'Mild (5–9)' },
      { min: 10, band: 'moderate', label: 'Moderate (10–14)' },
      { min: 15, band: 'moderately_severe', label: 'Moderately severe (15–19)' },
      { min: 20, band: 'severe', label: 'Severe (20–27)' },
    ],
  },
  gad7: {
    label: 'GAD-7 (anxiety)',
    items: [
      'Feeling nervous, anxious, or on edge',
      'Not being able to stop or control worrying',
      'Worrying too much about different things',
      'Trouble relaxing',
      'Being so restless that it is hard to sit still',
      'Becoming easily annoyed or irritable',
      'Feeling afraid, as if something awful might happen',
    ],
    bands: [
      { min: 0, band: 'minimal', label: 'Minimal (0–4)' },
      { min: 5, band: 'mild', label: 'Mild (5–9)' },
      { min: 10, band: 'moderate', label: 'Moderate (10–14)' },
      { min: 15, band: 'severe', label: 'Severe (15–21)' },
    ],
  },
} as const

export type Instrument = keyof typeof INSTRUMENTS
export const ANSWER_LABELS = ['Not at all', 'Several days', 'More than half the days', 'Nearly every day'] as const

export const assessmentSchema = z
  .object({
    patientId: z.string().uuid(),
    instrument: z.enum(['phq9', 'gad7']),
    answers: z.array(z.number().int().min(0).max(3)),
    assessedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    notes: z.string().trim().max(2000).optional(),
  })
  .strict()
  .refine((v) => v.answers.length === INSTRUMENTS[v.instrument].items.length, {
    message: 'Answer every question',
    path: ['answers'],
  })

export const riskReviewSchema = z
  .object({
    action: z.enum(['safety_plan', 'referred_specialist', 'admitted', 'community_follow_up', 'no_current_risk']),
    note: z.string().trim().min(3).max(2000),
  })
  .strict()

export const RISK_ACTION_LABEL: Record<z.infer<typeof riskReviewSchema>['action'], string> = {
  safety_plan: 'Safety plan agreed',
  referred_specialist: 'Referred to psychiatry / specialist',
  admitted: 'Admitted',
  community_follow_up: 'Community follow-up arranged',
  no_current_risk: 'Assessed: no current risk',
}

export type Scored = { total: number; band: string; bandLabel: string; selfHarmRisk: boolean }

export function scoreAssessment(instrument: Instrument, answers: number[]): Scored {
  const def = INSTRUMENTS[instrument]
  if (answers.length !== def.items.length || answers.some((a) => !Number.isInteger(a) || a < 0 || a > 3)) {
    throw new Error('INVALID_ANSWERS')
  }
  const total = answers.reduce((s, a) => s + a, 0)
  const hit = [...def.bands].reverse().find((b) => total >= b.min)!
  return {
    total,
    band: hit.band,
    bandLabel: hit.label,
    selfHarmRisk: instrument === 'phq9' && (answers[8] ?? 0) > 0,
  }
}

/** Suggested next step for the band; the clinician decides. */
export function suggestedAction(instrument: Instrument, scored: Scored): string {
  if (scored.selfHarmRisk) return 'Ask about suicide risk today and agree a safety plan before the client leaves.'
  if (scored.total >= 15) return 'Clinical review and treatment plan (psychological therapy and/or medication); consider referral.'
  if (scored.total >= 10) return instrument === 'phq9' ? 'Offer counselling or psychological therapy; rescreen in 2–4 weeks.' : 'Offer counselling; rescreen in 2–4 weeks.'
  if (scored.total >= 5) return 'Watchful waiting and psychoeducation; rescreen at the next visit.'
  return 'No action needed now.'
}
