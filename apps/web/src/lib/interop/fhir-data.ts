import {
  SYSTEMS,
  conditionToFhir,
  dateBoundFilters,
  diagnosticReportToFhir,
  encounterToFhir,
  medicationRequestToFhir,
  observationToFhir,
  organizationToFhir,
  patientToFhir,
  practitionerToFhir,
  specimenToFhir,
  type DateBound,
  type FhirResource,
  type ProvenFhirResource,
  type SearchPlan,
} from '@synapse/interop/fhir'

/**
 * Tenant-scoped reads for the FHIR API. Every query filters on the caller's
 * tenant_id (from the credential), so a partner can never see another
 * facility's rows even by id. Returns FHIR resources, or an error code.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = any

export type DataScope = { tenantId: string; shareNationalId: boolean }
export type DataResult = { ok: true; resources: FhirResource[] } | { ok: false; code: string }

function escapeLike(v: string): string {
  return v.replace(/[\\%_]/g, (c) => `\\${c}`)
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyDates(q: any, column: string, bounds: DateBound[] | undefined) {
  for (const f of dateBoundFilters(bounds ?? [])) q = q[f.op](column, f.value)
  return q
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function page(q: any, plan: SearchPlan) {
  if (plan.ids.length) q = q.in('id', plan.ids)
  return q.range(plan.offset, plan.offset + Math.max(plan.count, 1) - 1)
}

const PATIENT_COLS = 'id, mrn, full_name, dob, sex, phone, district, village, nin, is_deleted, updated_at'
const ENCOUNTER_COLS = 'id, patient_id, clinician_id, status, visit_date, signed_at, disposition_at, chief_complaint, metadata, is_deleted, updated_at'
const DX_COLS = 'id, encounter_id, stem_code, title, certainty, diagnosis_type, icd_release, selected_by, created_at, updated_at, is_deleted, encounters!inner(patient_id, tenant_id)'
const OBS_COLS = 'id, patient_id, encounter_id, lab_order_id, loinc_code, test_name, result_value, value, numeric_value, unit, reference_range, abnormal_flag, status, verified_at, verified_by, updated_at, released_to_patient_at'
const REPORT_COLS = 'id, patient_id, encounter_id, clinical_result_id, status, released_at, verified_by, updated_at, lab_orders!inner(loinc_code, test_name, tenant_id)'
const RX_COLS = 'id, patient_id, encounter_id, medication_display, dose, quantity, unit, prescriber_id, status, created_at, updated_at, hospital_drug_order_id'
const PRACT_COLS = 'id, full_name, first_name, last_name, gender, license_number, specialty_confirmed, is_deleted, updated_at, role'
const SPECIMEN_COLS = 'id, accession_number, patient_id, specimen_type, lab_order_id, collected_at, updated_at'

function first<T>(v: T | T[] | null | undefined): T | null {
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null)
}

async function organization(db: Db, tenantId: string): Promise<FhirResource | null> {
  const [{ data: t }, { data: conn }] = await Promise.all([
    db.from('tenants').select('id, name, slug, facility_type, district, address, phone, country_code, is_active, updated_at').eq('id', tenantId).maybeSingle(),
    db.from('interop_tenant_connections').select('config').eq('tenant_id', tenantId).eq('system', 'dhis2').eq('instance_key', 'default').maybeSingle(),
  ])
  if (!t) return null
  const orgUnit = (conn?.config as Record<string, unknown> | undefined)?.org_unit
  return organizationToFhir({ ...t, dhis2_org_unit_id: typeof orgUnit === 'string' ? orgUnit : null })
}

export async function searchResources(db: Db, resource: ProvenFhirResource, plan: SearchPlan, scope: DataScope): Promise<DataResult> {
  const t = scope.tenantId
  if (plan.count === 0) return { ok: true, resources: [] }
  switch (resource) {
    case 'Organization': {
      if (plan.ids.length && !plan.ids.includes(t)) return { ok: true, resources: [] }
      if (plan.offset > 0) return { ok: true, resources: [] }
      const org = await organization(db, t)
      return { ok: true, resources: org ? [org] : [] }
    }
    case 'Patient': {
      let q = db.from('patients').select(PATIENT_COLS).eq('tenant_id', t).eq('is_deleted', false).order('created_at', { ascending: false })
      if (plan.name) q = q.ilike('full_name', `%${escapeLike(plan.name)}%`)
      if (plan.gender) {
        if (plan.gender === 'male') q = q.eq('sex', 'M')
        else if (plan.gender === 'female') q = q.eq('sex', 'F')
        else return { ok: true, resources: [] }
      }
      if (plan.identifier) {
        const { system, value } = plan.identifier
        if (system === SYSTEMS.ugNin) {
          if (!scope.shareNationalId) return { ok: false, code: 'NIN_SEARCH_NOT_GRANTED' }
          q = q.eq('nin', value.toUpperCase())
        } else if (!system || system === SYSTEMS.mrn) {
          q = q.eq('mrn', value)
        } else {
          return { ok: true, resources: [] }
        }
      }
      q = applyDates(q, 'dob', plan.birthdate)
      q = applyDates(q, 'updated_at', plan.lastUpdated)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return { ok: true, resources: (data ?? []).map((r: never) => patientToFhir(r, { tenantId: t, includeNationalId: scope.shareNationalId })) }
    }
    case 'Practitioner': {
      let q = db.from('profiles').select(PRACT_COLS).eq('tenant_id', t).order('created_at', { ascending: true })
      if (plan.name) q = q.ilike('full_name', `%${escapeLike(plan.name)}%`)
      if (plan.identifier) q = q.eq('license_number', plan.identifier.value)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return { ok: true, resources: (data ?? []).map((r: never) => practitionerToFhir(r)) }
    }
    case 'Encounter': {
      let q = db.from('encounters').select(ENCOUNTER_COLS).eq('tenant_id', t).eq('is_deleted', false).order('visit_date', { ascending: false })
      if (plan.patient) q = q.eq('patient_id', plan.patient)
      if (plan.status) {
        const map: Record<string, string[]> = { arrived: ['open'], 'in-progress': ['in_progress'], finished: ['signed', 'completed'], cancelled: ['cancelled'] }
        const local = map[plan.status]
        if (!local) return { ok: true, resources: [] }
        q = q.in('status', local)
      }
      q = applyDates(q, 'visit_date', plan.date)
      q = applyDates(q, 'updated_at', plan.lastUpdated)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return { ok: true, resources: (data ?? []).map((r: never) => encounterToFhir(r, { tenantId: t })) }
    }
    case 'Condition': {
      let q = db.from('encounter_diagnoses').select(DX_COLS).eq('tenant_id', t).eq('is_deleted', false).eq('encounters.tenant_id', t).order('created_at', { ascending: false })
      if (plan.patient) q = q.eq('encounters.patient_id', plan.patient)
      if (plan.encounter) q = q.eq('encounter_id', plan.encounter)
      if (plan.code) {
        if (plan.code.system && plan.code.system !== SYSTEMS.icd11Mms) return { ok: true, resources: [] }
        q = q.ilike('stem_code', `${escapeLike(plan.code.code)}%`)
      }
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return {
        ok: true,
        resources: (data ?? []).map((r: Record<string, unknown>) =>
          conditionToFhir({ ...(r as object), patient_id: (first(r.encounters as never) as { patient_id?: string } | null)?.patient_id ?? null } as never),
        ),
      }
    }
    case 'Observation': {
      // Only verified, released results leave the facility.
      let q = db.from('lab_results').select(OBS_COLS).eq('tenant_id', t).in('status', ['final', 'amended', 'corrected']).not('verified_at', 'is', null).order('verified_at', { ascending: false })
      if (plan.patient) q = q.eq('patient_id', plan.patient)
      if (plan.encounter) q = q.eq('encounter_id', plan.encounter)
      if (plan.category && plan.category !== 'laboratory' && !plan.category.endsWith('|laboratory')) return { ok: true, resources: [] }
      if (plan.code) {
        if (plan.code.system && plan.code.system !== SYSTEMS.loinc) return { ok: true, resources: [] }
        q = q.eq('loinc_code', plan.code.code)
      }
      q = applyDates(q, 'verified_at', plan.date)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return { ok: true, resources: (data ?? []).map((r: never) => observationToFhir(r)) }
    }
    case 'DiagnosticReport': {
      let q = db.from('lab_reports').select(REPORT_COLS).eq('tenant_id', t).in('status', ['FINAL', 'AMENDED']).order('released_at', { ascending: false })
      if (plan.patient) q = q.eq('patient_id', plan.patient)
      if (plan.code) {
        if (plan.code.system && plan.code.system !== SYSTEMS.loinc) return { ok: true, resources: [] }
        q = q.eq('lab_orders.loinc_code', plan.code.code)
      }
      q = applyDates(q, 'released_at', plan.date)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return {
        ok: true,
        resources: (data ?? []).map((r: Record<string, unknown>) => {
          const order = first(r.lab_orders as never) as { loinc_code?: string; test_name?: string } | null
          return diagnosticReportToFhir({ ...(r as object), loinc_code: order?.loinc_code ?? null, test_name: order?.test_name ?? null } as never, { tenantId: t })
        }),
      }
    }
    case 'MedicationRequest': {
      let q = db.from('clinical_prescriptions').select(RX_COLS).eq('tenant_id', t).order('created_at', { ascending: false })
      if (plan.patient) q = q.eq('patient_id', plan.patient)
      if (plan.encounter) q = q.eq('encounter_id', plan.encounter)
      if (plan.status) {
        const map: Record<string, string[]> = { active: ['active', 'verified'], completed: ['dispensed'], cancelled: ['cancelled'], stopped: ['returned'] }
        const local = map[plan.status]
        if (!local) return { ok: true, resources: [] }
        q = q.in('status', local)
      }
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      const rows = (data ?? []) as Array<Record<string, unknown>>
      const orderIds = [...new Set(rows.map((r) => r.hospital_drug_order_id).filter(Boolean))] as string[]
      const codes = new Map<string, { atc_code?: string | null; epharm_product_id?: string | null }>()
      if (orderIds.length) {
        const { data: orders } = await db.from('hospital_drug_orders').select('id, atc_code, epharm_product_id').eq('tenant_id', t).in('id', orderIds)
        for (const o of (orders ?? []) as Array<{ id: string; atc_code: string | null; epharm_product_id: string | null }>) codes.set(o.id, o)
      }
      return {
        ok: true,
        resources: rows.map((r) => {
          const c = codes.get(String(r.hospital_drug_order_id ?? ''))
          return medicationRequestToFhir({ ...(r as object), atc_code: c?.atc_code ?? null, product_id: c?.epharm_product_id ?? null } as never, { tenantId: t })
        }),
      }
    }
    case 'Specimen': {
      let q = db.from('lab_specimens').select(SPECIMEN_COLS).eq('tenant_id', t).order('created_at', { ascending: false })
      if (plan.patient) q = q.eq('patient_id', plan.patient)
      if (plan.accession) q = q.eq('accession_number', plan.accession)
      const { data, error } = await page(q, plan)
      if (error) return { ok: false, code: 'QUERY_FAILED' }
      return { ok: true, resources: (data ?? []).map((r: never) => specimenToFhir(r)) }
    }
  }
}

export async function readResource(db: Db, resource: ProvenFhirResource, id: string, scope: DataScope): Promise<FhirResource | null | 'error'> {
  const r = await searchResources(db, resource, { ids: [id], date: [], lastUpdated: [], count: 1, offset: 0 }, scope)
  if (!r.ok) return 'error'
  return r.resources[0] ?? null
}
