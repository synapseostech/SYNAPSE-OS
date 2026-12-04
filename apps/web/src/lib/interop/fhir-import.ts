import { randomBytes } from 'node:crypto'
import {
  decidePatientMatch,
  encounterToFhir,
  parseInboundEncounter,
  parseInboundPatient,
  patientToFhir,
  type FhirResource,
  type FhirValidationIssue,
} from '@synapse/interop/fhir'
import { findDuplicatePatients } from '../hospital-dept/patient-duplicates'

/**
 * FHIR create for Patient and Encounter from a partner (UgandaEMR/OpenMRS).
 * Idempotent per (facility, partner, resource type, partner id): a resend
 * returns the record created the first time. Duplicate matching uses the same
 * rule as registration at the front desk (findDuplicatePatients); a possible
 * duplicate is queued for a person to decide and nothing is written.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export type ImportScope = { tenantId: string; partnerClientId: string; sourceSystem: string }

export type ImportOutcome =
  | { kind: 'created' | 'linked'; resource: FhirResource; localId: string }
  | { kind: 'review'; recordId: string | null; candidateCount: number }
  | { kind: 'invalid'; issues: FhirValidationIssue[] }
  | { kind: 'unprocessable'; message: string }
  | { kind: 'error'; code: string }

function generateMrn(tenantId: string): string {
  const shortId = tenantId.replace(/-/g, '').slice(0, 4).toUpperCase()
  return `${shortId}-${Date.now().toString(36).toUpperCase()}-${randomBytes(4).toString('hex').toUpperCase()}`
}

async function priorImport(db: Db, scope: ImportScope, resourceType: string, sourceId: string) {
  const { data } = await db
    .from('interop_import_records')
    .select('id, local_id, action')
    .eq('tenant_id', scope.tenantId)
    .eq('source_system', scope.sourceSystem)
    .eq('resource_type', resourceType)
    .eq('source_id', sourceId)
    .maybeSingle()
  return data as { id: string; local_id: string | null; action: string } | null
}

async function saveImport(db: Db, scope: ImportScope, row: Record<string, unknown>) {
  const { data, error } = await db
    .from('interop_import_records')
    .upsert(
      { tenant_id: scope.tenantId, partner_client_id: scope.partnerClientId, source_system: scope.sourceSystem, updated_at: new Date().toISOString(), ...row },
      { onConflict: 'tenant_id,source_system,resource_type,source_id' },
    )
    .select('id')
    .maybeSingle()
  return error ? null : ((data as { id: string } | null)?.id ?? null)
}

const PATIENT_COLS = 'id, mrn, full_name, dob, sex, phone, district, village, nin, is_deleted, updated_at'

export async function importPatient(db: Db, scope: ImportScope, body: unknown): Promise<ImportOutcome> {
  const parsed = parseInboundPatient(body)
  if (!parsed.ok) return { kind: 'invalid', issues: parsed.issues }
  const p = parsed.value

  const prior = await priorImport(db, scope, 'Patient', p.sourceId)
  if (prior?.action === 'review' && !prior.local_id) return { kind: 'review', recordId: prior.id, candidateCount: 0 }
  if (prior?.action === 'rejected') return { kind: 'unprocessable', message: 'This record was rejected by the facility after duplicate review' }

  let candidates: Array<{ id: string; nin: string | null; dob: string | null }> = []
  if (!prior?.local_id) {
    try {
      candidates = await findDuplicatePatients(db, scope.tenantId, { full_name: p.fullName, dob: p.dob, phone: p.phone, nin: p.nin })
    } catch {
      return { kind: 'error', code: 'DUPLICATE_CHECK_FAILED' }
    }
  }
  const decision = decidePatientMatch({ previouslyImportedId: prior?.local_id ?? null, incoming: p, candidates })

  if (decision.action === 'review') {
    const recordId = await saveImport(db, scope, {
      resource_type: 'Patient', source_id: p.sourceId, action: 'review', local_id: null,
      candidate_ids: decision.candidateIds, reason: decision.reason,
    })
    return { kind: 'review', recordId, candidateCount: decision.candidateIds.length }
  }

  if (decision.action === 'link') {
    const { data } = await db.from('patients').select(PATIENT_COLS).eq('tenant_id', scope.tenantId).eq('id', decision.patientId).maybeSingle()
    if (!data) return { kind: 'error', code: 'LINKED_PATIENT_MISSING' }
    await saveImport(db, scope, { resource_type: 'Patient', source_id: p.sourceId, action: 'linked', local_id: data.id, candidate_ids: [], reason: decision.reason })
    return { kind: 'linked', localId: data.id, resource: patientToFhir(data, { tenantId: scope.tenantId }) }
  }

  let created: Record<string, unknown> | null = null
  for (let attempt = 0; attempt < 3 && !created; attempt++) {
    const { data, error } = await db
      .from('patients')
      .insert({
        tenant_id: scope.tenantId,
        hospital_id: scope.tenantId,
        mrn: generateMrn(scope.tenantId),
        full_name: p.fullName,
        dob: p.dob ?? null,
        sex: p.sex,
        phone: p.phone ?? null,
        district: p.district ?? null,
        nin: p.nin ?? null,
        is_deleted: false,
      })
      .select(PATIENT_COLS)
      .single()
    if (!error) created = data
    else if (error.code !== '23505') return { kind: 'error', code: 'PATIENT_INSERT_FAILED' }
  }
  if (!created) return { kind: 'error', code: 'PATIENT_INSERT_FAILED' }
  await saveImport(db, scope, { resource_type: 'Patient', source_id: p.sourceId, action: 'created', local_id: created.id, candidate_ids: [], reason: decision.reason })
  return { kind: 'created', localId: String(created.id), resource: patientToFhir(created as never, { tenantId: scope.tenantId }) }
}

const ENCOUNTER_COLS = 'id, patient_id, clinician_id, status, visit_date, signed_at, disposition_at, chief_complaint, metadata, is_deleted, updated_at'

export async function importEncounter(db: Db, scope: ImportScope, body: unknown): Promise<ImportOutcome> {
  const parsed = parseInboundEncounter(body)
  if (!parsed.ok) return { kind: 'invalid', issues: parsed.issues }
  const e = parsed.value

  const prior = await priorImport(db, scope, 'Encounter', e.sourceId)
  if (prior?.local_id) {
    const { data } = await db.from('encounters').select(ENCOUNTER_COLS).eq('tenant_id', scope.tenantId).eq('id', prior.local_id).maybeSingle()
    if (data) return { kind: 'linked', localId: data.id, resource: encounterToFhir(data, { tenantId: scope.tenantId }) }
  }

  let patientId: string | null = null
  if (e.subject.kind === 'local') {
    const { data } = await db.from('patients').select('id').eq('tenant_id', scope.tenantId).eq('id', e.subject.id).maybeSingle()
    patientId = data?.id ?? null
  } else {
    const p = await priorImport(db, scope, 'Patient', e.subject.sourceId)
    patientId = p?.local_id ?? null
  }
  if (!patientId) return { kind: 'unprocessable', message: 'subject Patient is not known at this facility: import the Patient first' }

  const { data, error } = await db
    .from('encounters')
    .insert({
      tenant_id: scope.tenantId,
      hospital_id: scope.tenantId,
      patient_id: patientId,
      status: e.status,
      visit_date: e.visitDate,
      chief_complaint: e.chiefComplaint ?? null,
      is_deleted: false,
      metadata: { source: 'fhir-import', source_system: scope.sourceSystem, source_id: e.sourceId, encounter_class: e.classCode ?? null },
    })
    .select(ENCOUNTER_COLS)
    .single()
  if (error || !data) return { kind: 'error', code: 'ENCOUNTER_INSERT_FAILED' }
  await saveImport(db, scope, { resource_type: 'Encounter', source_id: e.sourceId, action: 'created', local_id: data.id, candidate_ids: [], reason: 'imported' })
  return { kind: 'created', localId: data.id, resource: encounterToFhir(data, { tenantId: scope.tenantId }) }
}
