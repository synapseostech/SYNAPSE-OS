/**
 * NIRA — National Identification and Registration Authority.
 *
 * Purpose: confirm that a NIN, card number and demographics belong together
 * when a patient is registered. Synapse asks a yes/no question per field and
 * stores only the answer (match / no match, which fields matched, when). It
 * does not pull or keep NIRA's copy of the person's data.
 *
 * Live: NIRA third-party verification is granted per institution under a
 * signed data-sharing agreement, usually through UGhub (NITA-U). The interface
 * spec is released with the agreement, so live transport is `spec_pending`.
 */

import type { ConnectorResult } from "../runtime/contract"
import { describeConnector, fail, gate, sandboxHash, stateHealth, type NationalConnectionConfig, type SystemDescriptor } from "./common"

export const NIRA_DESCRIPTOR: SystemDescriptor = {
  system: "nira",
  name: "NIRA identity verification",
  authority: "NIRA (via NITA-U UGhub)",
  standard: "NIRA third-party verification API (spec issued with the data-sharing agreement)",
  direction: "outbound",
  liveTransport: "spec_pending",
  configFields: [
    { key: "endpoint_url", label: "Verification endpoint", secret: false, required: true, help: "Issued by NIRA/NITA-U with the agreement" },
    { key: "institution_code", label: "Institution code", secret: false, required: true },
  ],
  secretFields: [
    { key: "client_id", label: "Client ID", secret: true, required: true },
    { key: "client_secret", label: "Client secret", secret: true, required: true },
  ],
}

export type NiraVerifyRequest = {
  nin: string
  cardNumber?: string
  surname: string
  givenNames: string
  dateOfBirth?: string
  /** Who asked, for NIRA's audit (staff profile id, never their name). */
  requestedBy: string
}

export type NiraVerifyResult = {
  status: "match" | "partial" | "no_match" | "nin_not_found"
  matched: { nin: boolean; cardNumber: boolean | null; surname: boolean; givenNames: boolean; dateOfBirth: boolean | null }
  reference: string
  sandbox: boolean
  checkedAt: string
}

const NIN_RE = /^(C|P|A)[MF][A-Z0-9]{12}$/

/** NINs are 14 characters: C/P/A (citizen/…), M/F, then 12 alphanumerics. */
export function validateNin(nin: string): string | null {
  const v = nin.trim().toUpperCase()
  if (v.length !== 14) return "NIN must be 14 characters"
  if (!NIN_RE.test(v)) return "NIN format not recognised"
  return null
}

export function createNiraAdapter(cfg: NationalConnectionConfig) {
  const now = () => cfg.now?.() ?? new Date()
  return {
    describe: () => describeConnector(NIRA_DESCRIPTOR, cfg.tenantId),
    health: () => stateHealth(NIRA_DESCRIPTOR, cfg),
    async verifyIdentity(req: NiraVerifyRequest): Promise<ConnectorResult<NiraVerifyResult>> {
      const blocked = gate(NIRA_DESCRIPTOR, cfg)
      if (blocked) return blocked
      const formatError = validateNin(req.nin)
      if (formatError) return fail("INVALID_NIN", formatError)
      if (!req.surname.trim() || !req.givenNames.trim()) return fail("INVALID_REQUEST", "surname and given names are required")

      // Sandbox: deterministic from the NIN so tests and training are repeatable.
      // NIN ending 0000 → not found; ending 9999 → names do not match; else match.
      const nin = req.nin.trim().toUpperCase()
      const checkedAt = now().toISOString()
      const reference = `SBX-NIRA-${sandboxHash(nin + req.requestedBy).toString(36).toUpperCase()}`
      if (nin.endsWith("0000")) {
        return { ok: true, data: { status: "nin_not_found", matched: { nin: false, cardNumber: null, surname: false, givenNames: false, dateOfBirth: null }, reference, sandbox: true, checkedAt } }
      }
      const namesMatch = !nin.endsWith("9999")
      return {
        ok: true,
        data: {
          status: namesMatch ? "match" : "partial",
          matched: {
            nin: true,
            cardNumber: req.cardNumber ? true : null,
            surname: namesMatch,
            givenNames: namesMatch,
            dateOfBirth: req.dateOfBirth ? true : null,
          },
          reference,
          sandbox: true,
          checkedAt,
        },
      }
    },
  }
}
