/**
 * CPHL — Central Public Health Laboratories (UNHLS), Butabika.
 *
 * Scope: HIV viral load and early infant diagnosis (EID) samples referred
 * through the national sample transport (hub) network, and their results.
 * Synapse sends a referral (form number, facility, ART/EID number, sample
 * type, collection time) and later pulls results to file them as LOINC
 * Observations against the original lab order.
 *
 * Live: CPHL issues API access to facility systems (UgandaEMR uses it) on
 * request through MoH/ACP; the endpoint and payload spec come with access, so
 * live transport is `spec_pending`.
 */

import type { ConnectorResult } from "../runtime/contract"
import { describeConnector, fail, gate, sandboxHash, stateHealth, type NationalConnectionConfig, type SystemDescriptor } from "./common"

export const CPHL_DESCRIPTOR: SystemDescriptor = {
  system: "cphl",
  name: "CPHL viral load & EID",
  authority: "Ministry of Health — CPHL / UNHLS",
  standard: "CPHL results and sample-referral API (spec issued with access); results filed as FHIR Observation with LOINC",
  direction: "both",
  liveTransport: "spec_pending",
  configFields: [
    { key: "endpoint_url", label: "CPHL API base URL", secret: false, required: true },
    { key: "facility_hmis_code", label: "Facility HMIS / DHIS2 code", secret: false, required: true, help: "As registered with CPHL" },
    { key: "hub_code", label: "Sample transport hub", secret: false, required: false },
  ],
  secretFields: [{ key: "api_token", label: "API token", secret: true, required: true }],
}

export type CphlTest = "HIV_VL" | "EID_PCR"

/**
 * LOINC codes, the same ones UgandaEMR maps through CIEL. Confirm against
 * CPHL's code list when access is granted (docs/interop/README.md).
 */
export const CPHL_LOINC: Record<CphlTest, { code: string; display: string; unit?: string }> = {
  HIV_VL: { code: "25836-8", display: "HIV 1 RNA [#/volume] (viral load) in Serum or Plasma by NAA with probe detection", unit: "{copies}/mL" },
  EID_PCR: { code: "44871-2", display: "HIV 1 proviral DNA [Presence] in Blood by NAA with probe detection" },
}

export type CphlReferral = {
  labOrderId: string
  formNumber: string
  test: CphlTest
  sampleType: "plasma" | "DBS" | "whole_blood"
  collectedAt: string
  /** ART number for VL, EID number for infants. Not the name. */
  programmeNumber: string
  sex: "M" | "F"
  dateOfBirth?: string
  onArtSince?: string
  regimen?: string
}

export type CphlReferralReceipt = { referralId: string; sampleBarcode: string; sandbox: boolean }

export type CphlResult = {
  referralId: string
  labOrderId: string
  test: CphlTest
  loinc: string
  status: "final" | "rejected"
  valueQuantity?: number
  valueText?: string
  unit?: string
  suppressed?: boolean
  rejectionReason?: string
  testedAt: string
  sandbox: boolean
}

export function validateReferral(r: CphlReferral): string | null {
  if (!/^[A-Za-z0-9-]{4,30}$/.test(r.formNumber)) return "formNumber must be 4–30 letters, digits or dashes"
  if (!r.programmeNumber.trim()) return "ART or EID number is required"
  if (r.test === "EID_PCR" && r.sampleType !== "DBS") return "EID samples are dried blood spots (DBS)"
  if (Number.isNaN(new Date(r.collectedAt).getTime())) return "collectedAt must be a date-time"
  return null
}

/** VL ≥ 1000 copies/mL is non-suppressed under the Uganda consolidated guidelines. */
export function isSuppressed(copiesPerMl: number): boolean {
  return copiesPerMl < 1000
}

export function createCphlAdapter(cfg: NationalConnectionConfig) {
  const now = () => cfg.now?.() ?? new Date()
  const sandboxStore = new Map<string, CphlReferral>()
  return {
    describe: () => describeConnector(CPHL_DESCRIPTOR, cfg.tenantId),
    health: () => stateHealth(CPHL_DESCRIPTOR, cfg),
    async submitReferral(r: CphlReferral): Promise<ConnectorResult<CphlReferralReceipt>> {
      const blocked = gate(CPHL_DESCRIPTOR, cfg)
      if (blocked) return blocked
      const invalid = validateReferral(r)
      if (invalid) return fail("INVALID_REFERRAL", invalid)
      const id = `SBX-CPHL-${sandboxHash(r.formNumber + r.labOrderId).toString(36).toUpperCase()}`
      sandboxStore.set(id, r)
      return { ok: true, data: { referralId: id, sampleBarcode: `${r.test === "HIV_VL" ? "VL" : "EID"}${r.formNumber}`, sandbox: true } }
    },
    async fetchResults(referralIds: string[]): Promise<ConnectorResult<CphlResult[]>> {
      const blocked = gate(CPHL_DESCRIPTOR, cfg)
      if (blocked) return blocked
      const testedAt = now().toISOString()
      const results: CphlResult[] = []
      for (const id of referralIds) {
        const r = sandboxStore.get(id)
        if (!r) continue
        const h = sandboxHash(id)
        if (r.test === "HIV_VL") {
          const copies = h % 3 === 0 ? 2400 + (h % 5000) : h % 150
          results.push({
            referralId: id, labOrderId: r.labOrderId, test: r.test, loinc: CPHL_LOINC.HIV_VL.code, status: "final",
            valueQuantity: copies, unit: "{copies}/mL", suppressed: isSuppressed(copies), testedAt, sandbox: true,
          })
        } else {
          results.push({
            referralId: id, labOrderId: r.labOrderId, test: r.test, loinc: CPHL_LOINC.EID_PCR.code, status: "final",
            valueText: h % 10 === 0 ? "Detected" : "Not detected", testedAt, sandbox: true,
          })
        }
      }
      return { ok: true, data: results }
    },
  }
}
