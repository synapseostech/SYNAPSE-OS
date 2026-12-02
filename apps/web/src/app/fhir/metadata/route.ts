import { NextRequest, NextResponse } from 'next/server'
import { buildCapabilityStatement } from '@synapse/interop/fhir'
import { fhirBaseUrl } from '../_lib/serve'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  return NextResponse.json(buildCapabilityStatement(new Date(), fhirBaseUrl(req)), {
    headers: { 'Content-Type': 'application/fhir+json; charset=utf-8', 'Cache-Control': 'public, max-age=300' },
  })
}
