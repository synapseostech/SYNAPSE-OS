import { NextRequest, NextResponse } from 'next/server'
import { fhirBaseUrl } from '../../_lib/serve'

export const dynamic = 'force-dynamic'

/** SMART App Launch discovery (backend-services subset). */
export async function GET(req: NextRequest) {
  const base = fhirBaseUrl(req)
  return NextResponse.json(
    {
      token_endpoint: `${base}/auth/token`,
      grant_types_supported: ['client_credentials'],
      token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
      scopes_supported: [
        'system/*.read', 'system/*.rs',
        'system/Patient.read', 'system/Patient.write', 'system/Encounter.read', 'system/Encounter.write',
        'system/Observation.read', 'system/Condition.read', 'system/MedicationRequest.read',
        'system/DiagnosticReport.read', 'system/Practitioner.read', 'system/Organization.read', 'system/Specimen.read',
      ],
      capabilities: ['client-confidential-symmetric', 'permission-v1', 'permission-v2'],
    },
    { headers: { 'Cache-Control': 'public, max-age=300' } },
  )
}
