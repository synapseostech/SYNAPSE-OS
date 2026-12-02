import { NextRequest } from 'next/server'
import { handleFhirCreate, handleFhirSearch } from '../_lib/serve'

export const dynamic = 'force-dynamic'

type Params = { resource: string }

export async function GET(req: NextRequest, context: { params: Promise<Params> }) {
  const { resource } = await context.params
  return handleFhirSearch(req, resource)
}

export async function POST(req: NextRequest, context: { params: Promise<Params> }) {
  const { resource } = await context.params
  return handleFhirCreate(req, resource)
}
