/** Who may send a chest X-ray for CAD screening (triage, radiography, clinicians). */
export const CXR_SCREEN_ROLES = new Set([
  'radiographer', 'radiologist', 'doctor', 'clinical_officer', 'nurse', 'hospital_admin',
])

/** Who decides that a screened person is presumptive TB and goes on for a confirmatory test. */
export const CXR_REVIEW_ROLES = new Set(['radiologist', 'doctor', 'clinical_officer', 'hospital_admin'])

export const TB_SYMPTOMS = ['cough_2_weeks', 'fever', 'night_sweats', 'weight_loss', 'haemoptysis', 'contact'] as const
