/**
 * Health insurers and the planned National Health Insurance Scheme (UHI).
 *
 * Eligibility, pre-authorisation and claims, expressed as FHIR R4 financial
 * resources (CoverageEligibilityRequest, Claim with use=preauthorization or
 * claim). That is the payer-neutral standard; an insurer that only offers a
 * portal or a proprietary API is connected through a mapping layer on their
 * side or ours, agreed per insurer.
 *
 * Live transport is implemented for insurers that expose a FHIR endpoint:
 * POST {base}/CoverageEligibilityRequest/$submit style is NOT assumed; we POST
 * the resource to {base}/<ResourceType> and read the response resource, which
 * is plain FHIR REST. Claims are scrubbed (insurance/scrubber.ts) first and a
 * claim that fails the scrubber is never sent.
 */

import type { ConnectorResult } from "../runtime/contract"
import { scrubClaim, type ScrubDiagnosis } from "../insurance/scrubber"
import { SYSTEMS } from "../fhir/systems"
import { describeConnector, fail, gate, postJson, sandboxHash, stateHealth, type NationalConnectionConfig, type SystemDescriptor } from "./common"

export const INSURER_DESCRIPTOR: SystemDescriptor = {
  system: "insurer",
  name: "Insurer / UHI claims",
  authority: "Each insurer (and the NHIS authority once live), under a provider contract",
  standard: "FHIR R4 CoverageEligibilityRequest / Claim (preauthorization, claim) / ClaimResponse",
  direction: "both",
  liveTransport: "implemented",
  configFields: [
    { key: "insurer_code", label: "Insurer code", secret: false, required: true, help: "Short code, e.g. the insurer's IRA licence code" },
    { key: "endpoint_url", label: "Insurer FHIR base URL", secret: false, required: true },
    { key: "provider_id", label: "Provider number with this insurer", secret: false, required: true },
  ],
  secretFields: [{ key: "api_token", label: "API token", secret: true, required: true }],
}

export type EligibilityRequest = { memberNumber: string; serviceDate: string; patientRef: string }
export type EligibilityResult = {
  eligible: boolean
  plan?: string
  copayPercent?: number
  benefitBalanceUgx?: number
  reference: string
  sandbox: boolean
}

export type ClaimLine = { code: string; display: string; quantity: number; unitPriceUgx: number; kind: "service" | "drug" | "lab" }
export type ClaimInput = {
  use: "preauthorization" | "claim"
  claimId: string
  memberNumber: string
  patientRef: string
  encounterRef?: string
  diagnoses: ScrubDiagnosis[]
  lines: ClaimLine[]
  eligibilityConfirmed: boolean
  createdAt: string
}
export type ClaimResult = {
  outcome: "queued" | "complete" | "error" | "partial"
  status: "approved" | "pended" | "rejected"
  authorisationCode?: string
  approvedUgx?: number
  reference: string
  sandbox: boolean
  scrubWarnings: string[]
}

export function claimToFhir(input: ClaimInput, cfg: { tenantId: string; providerId: string; insurerCode: string }) {
  const total = input.lines.reduce((s, l) => s + l.quantity * l.unitPriceUgx, 0)
  return {
    resourceType: "Claim",
    identifier: [{ system: `https://synapseos.tech/fhir/sid/claim/${cfg.tenantId}`, value: input.claimId }],
    status: "active",
    type: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/claim-type", code: "professional" }] },
    use: input.use,
    patient: { reference: input.patientRef },
    created: input.createdAt,
    insurer: { identifier: { system: "https://synapseos.tech/fhir/sid/insurer", value: cfg.insurerCode } },
    provider: { identifier: { system: "https://synapseos.tech/fhir/sid/provider", value: cfg.providerId } },
    priority: { coding: [{ system: "http://terminology.hl7.org/CodeSystem/processpriority", code: "normal" }] },
    diagnosis: input.diagnoses
      .filter((d) => d.stemCode)
      .map((d, i) => ({ sequence: i + 1, diagnosisCodeableConcept: { coding: [{ system: SYSTEMS.icd11Mms, code: d.stemCode!, display: d.display }] } })),
    insurance: [{ sequence: 1, focal: true, identifier: { value: input.memberNumber }, coverage: { display: input.memberNumber } }],
    item: input.lines.map((l, i) => ({
      sequence: i + 1,
      productOrService: { coding: [{ system: `${SYSTEMS.localDrug}/${cfg.tenantId}`, code: l.code, display: l.display }], text: l.display },
      quantity: { value: l.quantity },
      unitPrice: { value: l.unitPriceUgx, currency: "UGX" },
      net: { value: l.quantity * l.unitPriceUgx, currency: "UGX" },
      encounter: input.encounterRef ? [{ reference: input.encounterRef }] : undefined,
    })),
    total: { value: total, currency: "UGX" },
  }
}

export function createInsurerAdapter(cfg: NationalConnectionConfig) {
  const headers = () => ({ Authorization: `Bearer ${cfg.secrets.api_token ?? ""}` })
  const base = () => String(cfg.config.endpoint_url ?? "").replace(/\/$/, "")
  return {
    describe: () => describeConnector(INSURER_DESCRIPTOR, cfg.tenantId),
    health: () => stateHealth(INSURER_DESCRIPTOR, cfg),

    async checkEligibility(req: EligibilityRequest): Promise<ConnectorResult<EligibilityResult>> {
      const blocked = gate(INSURER_DESCRIPTOR, cfg)
      if (blocked) return blocked
      if (!req.memberNumber.trim()) return fail("INVALID_REQUEST", "member number is required")
      if (cfg.mode === "sandbox") {
        const h = sandboxHash(req.memberNumber)
        const eligible = !req.memberNumber.toUpperCase().startsWith("X")
        return {
          ok: true,
          data: { eligible, plan: eligible ? "SANDBOX OUTPATIENT" : undefined, copayPercent: eligible ? 10 : undefined, benefitBalanceUgx: eligible ? 500_000 + (h % 1_000_000) : 0, reference: `SBX-ELIG-${h.toString(36)}`, sandbox: true },
        }
      }
      const body = {
        resourceType: "CoverageEligibilityRequest",
        status: "active",
        purpose: ["validation", "benefits"],
        patient: { reference: req.patientRef },
        servicedDate: req.serviceDate.slice(0, 10),
        created: new Date().toISOString(),
        insurer: { identifier: { value: cfg.config.insurer_code } },
        provider: { identifier: { value: cfg.config.provider_id } },
        insurance: [{ focal: true, coverage: { display: req.memberNumber } }],
      }
      const res = await postJson(cfg, `${base()}/CoverageEligibilityRequest`, body, headers())
      if (!res.ok) return res
      const r = (res.json ?? {}) as Record<string, unknown>
      const insurance = (r.insurance as Array<Record<string, unknown>> | undefined)?.[0]
      return { ok: true, data: { eligible: insurance?.inforce === true, reference: String(r.id ?? ""), sandbox: false } }
    },

    async submitClaim(input: ClaimInput): Promise<ConnectorResult<ClaimResult>> {
      const blocked = gate(INSURER_DESCRIPTOR, cfg)
      if (blocked) return blocked
      if (!input.lines.length) return fail("INVALID_CLAIM", "a claim needs at least one line")
      const scrub = scrubClaim({
        diagnoses: input.diagnoses,
        procedures: input.lines.filter((l) => l.kind !== "drug").map((l) => l.display),
        medications: input.lines.filter((l) => l.kind === "drug").map((l) => l.display),
        charges: input.lines.reduce((s, l) => s + l.quantity * l.unitPriceUgx, 0),
        eligibilityCovered: input.eligibilityConfirmed,
      })
      if (scrub.errors.length) return fail("CLAIM_SCRUB_FAILED", scrub.errors.join(" "))
      if (cfg.mode === "sandbox") {
        const h = sandboxHash(input.claimId)
        const total = input.lines.reduce((s, l) => s + l.quantity * l.unitPriceUgx, 0)
        return {
          ok: true,
          data: {
            outcome: "complete",
            status: h % 7 === 0 ? "pended" : "approved",
            authorisationCode: input.use === "preauthorization" ? `SBX-PA-${h.toString(36).toUpperCase()}` : undefined,
            approvedUgx: Math.round(total * 0.9),
            reference: `SBX-CLM-${h.toString(36).toUpperCase()}`,
            sandbox: true,
            scrubWarnings: scrub.warnings,
          },
        }
      }
      const body = claimToFhir(input, { tenantId: cfg.tenantId, providerId: String(cfg.config.provider_id), insurerCode: String(cfg.config.insurer_code) })
      const res = await postJson(cfg, `${base()}/Claim`, body, headers())
      if (!res.ok) return res
      const r = (res.json ?? {}) as Record<string, unknown>
      const outcome = String(r.outcome ?? "queued") as ClaimResult["outcome"]
      return {
        ok: true,
        data: {
          outcome,
          status: outcome === "error" ? "rejected" : outcome === "complete" ? "approved" : "pended",
          authorisationCode: typeof r.preAuthRef === "string" ? r.preAuthRef : undefined,
          reference: String(r.id ?? ""),
          sandbox: false,
          scrubWarnings: scrub.warnings,
        },
      }
    },
  }
}
