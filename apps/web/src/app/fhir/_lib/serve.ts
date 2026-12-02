import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import {
  classifyFhirHttpType,
  nextPageQuery,
  operationOutcome,
  parseFhirSearch,
  scopeAllows,
  searchsetBundle,
  validationOutcome,
  WRITABLE_FHIR_RESOURCES,
  type FhirInteraction,
  type ProvenFhirResource,
} from '@synapse/interop/fhir'
import { supabaseAdmin } from '@synapse/db/admin'
import { getCurrentUser } from '../../../lib/auth/getCurrentUser'
import { authenticateFhir, isAuthFailure, type FhirCaller } from '../../../lib/interop/fhir-auth'
import { interopRateLimit } from '../../../lib/interop/rate-limit'
import { clientIp, recordExchange, type ExchangeEntry } from '../../../lib/interop/audit'
import { readResource, searchResources } from '../../../lib/interop/fhir-data'
import { importEncounter, importPatient } from '../../../lib/interop/fhir-import'

/**
 * FHIR R4 partner API. Order of checks on every request: resource supported →
 * caller authenticated (tenant from the credential) → rate limit → SMART scope
 * → validate → tenant-scoped read/write → audit row. Responses never echo
 * patient data in errors, and the console never sees request bodies.
 */

const FHIR_JSON = 'application/fhir+json; charset=utf-8'
const MAX_BODY_BYTES = 1_000_000
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function fhirBaseUrl(req: NextRequest): string {
  const configured = process.env.FHIR_BASE_URL?.replace(/\/$/, '')
  return configured || `${req.nextUrl.origin}/fhir`
}

function respond(body: unknown, status: number, requestId: string, extra: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { 'Content-Type': FHIR_JSON, 'Cache-Control': 'no-store', 'X-Request-Id': requestId, ...extra },
  })
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const db = () => supabaseAdmin as any

type Ctx = { req: NextRequest; requestId: string; startedAt: number; resource: string; operation: string }

function audit(ctx: Ctx, caller: Partial<FhirCaller> | null, e: Partial<ExchangeEntry> & Pick<ExchangeEntry, 'outcome'>) {
  return recordExchange(db(), {
    tenantId: caller?.tenantId ?? null,
    partnerClientId: caller?.partnerClientId ?? null,
    actorProfileId: caller?.actorProfileId ?? null,
    direction: 'inbound',
    system: caller?.partnerKind ? `fhir:${caller.partnerKind}` : 'fhir',
    operation: ctx.operation,
    resourceType: ctx.resource,
    requestId: ctx.requestId,
    ip: clientIp(ctx.req),
    startedAt: ctx.startedAt,
    ...e,
  })
}

async function gateCaller(ctx: Ctx, interaction: FhirInteraction): Promise<{ caller: FhirCaller } | { response: NextResponse }> {
  const classified = classifyFhirHttpType(ctx.resource)
  if (classified === 'unknown') {
    return { response: respond(operationOutcome('error', 'not-found', `Unsupported FHIR resource type ${ctx.resource.slice(0, 40)}`), 404, ctx.requestId) }
  }
  if (classified !== 'proven') {
    return { response: respond(operationOutcome('error', 'not-supported', `${ctx.resource} is not served by Synapse; see /fhir/metadata`), 501, ctx.requestId) }
  }

  const auth = await authenticateFhir(ctx.req, db(), getCurrentUser)
  if (isAuthFailure(auth)) {
    await audit(ctx, { tenantId: auth.tenantId ?? undefined, partnerClientId: auth.partnerClientId ?? null }, { outcome: 'denied', httpStatus: auth.status, errorCode: auth.code })
    const headers: Record<string, string> = auth.status === 401 ? { 'WWW-Authenticate': 'Bearer realm="synapse-fhir", error="invalid_token"' } : {}
    return { response: respond(operationOutcome('error', auth.status === 503 ? 'exception' : auth.status === 401 ? 'login' : 'forbidden', auth.message), auth.status, ctx.requestId, headers) }
  }

  const limit = await interopRateLimit(auth.rateKey, auth.perMinute)
  if (!limit.success) {
    await audit(ctx, auth, { outcome: 'rate_limited', httpStatus: 429, errorCode: 'RATE_LIMITED' })
    return {
      response: respond(operationOutcome('error', 'throttled', 'Rate limit exceeded'), 429, ctx.requestId, {
        'Retry-After': String(Math.max(1, Math.ceil(limit.resetMs / 1000))),
      }),
    }
  }

  if (!scopeAllows(auth.scopes, ctx.resource, interaction)) {
    await audit(ctx, auth, { outcome: 'denied', httpStatus: 403, errorCode: 'INSUFFICIENT_SCOPE' })
    return { response: respond(operationOutcome('error', 'forbidden', `Scope does not allow ${interaction} on ${ctx.resource}`), 403, ctx.requestId) }
  }
  return { caller: auth }
}

export async function handleFhirSearch(req: NextRequest, resource: string) {
  const ctx: Ctx = { req, requestId: randomUUID(), startedAt: Date.now(), resource, operation: `search ${resource}` }
  const gate = await gateCaller(ctx, 'search')
  if ('response' in gate) return gate.response
  const { caller } = gate
  const type = resource as ProvenFhirResource

  const params = req.nextUrl.searchParams
  const parsed = parseFhirSearch(type, params)
  if (!parsed.ok) {
    await audit(ctx, caller, { outcome: 'invalid', httpStatus: 400, errorCode: 'BAD_SEARCH' })
    return respond(operationOutcome('error', 'invalid', parsed.error), 400, ctx.requestId)
  }
  const result = await searchResources(db(), type, parsed.plan, { tenantId: caller.tenantId, shareNationalId: caller.shareNationalId })
  if (!result.ok) {
    const forbidden = result.code === 'NIN_SEARCH_NOT_GRANTED'
    await audit(ctx, caller, { outcome: forbidden ? 'denied' : 'error', httpStatus: forbidden ? 403 : 500, errorCode: result.code })
    return respond(
      operationOutcome('error', forbidden ? 'forbidden' : 'exception', forbidden ? 'This client may not search by national ID' : 'Search failed'),
      forbidden ? 403 : 500,
      ctx.requestId,
    )
  }
  const ids = result.resources.map((r) => r.id)
  await audit(ctx, caller, { outcome: 'ok', httpStatus: 200, recordIds: ids, recordCount: ids.length })
  const bundle = searchsetBundle({
    baseUrl: fhirBaseUrl(req),
    resourceType: resource,
    resources: result.resources,
    selfQuery: params.toString(),
    nextQuery: nextPageQuery(params, parsed.plan, result.resources.length),
  })
  return respond(bundle, 200, ctx.requestId)
}

export async function handleFhirRead(req: NextRequest, resource: string, id: string) {
  const ctx: Ctx = { req, requestId: randomUUID(), startedAt: Date.now(), resource, operation: `read ${resource}` }
  const gate = await gateCaller(ctx, 'read')
  if ('response' in gate) return gate.response
  const { caller } = gate
  if (!UUID_RE.test(id)) {
    await audit(ctx, caller, { outcome: 'invalid', httpStatus: 404, errorCode: 'BAD_ID' })
    return respond(operationOutcome('error', 'not-found', `${resource}/${id.slice(0, 64)} was not found`), 404, ctx.requestId)
  }
  const found = await readResource(db(), resource as ProvenFhirResource, id, { tenantId: caller.tenantId, shareNationalId: caller.shareNationalId })
  if (found === 'error') {
    await audit(ctx, caller, { outcome: 'error', httpStatus: 500, errorCode: 'QUERY_FAILED', recordIds: [id] })
    return respond(operationOutcome('error', 'exception', 'Read failed'), 500, ctx.requestId)
  }
  if (!found) {
    // Same answer for "does not exist" and "belongs to another facility".
    await audit(ctx, caller, { outcome: 'ok', httpStatus: 404, recordIds: [id], recordCount: 0 })
    return respond(operationOutcome('error', 'not-found', `${resource}/${id} was not found`), 404, ctx.requestId)
  }
  await audit(ctx, caller, { outcome: 'ok', httpStatus: 200, recordIds: [id] })
  return respond(found, 200, ctx.requestId)
}

export async function handleFhirCreate(req: NextRequest, resource: string) {
  const ctx: Ctx = { req, requestId: randomUUID(), startedAt: Date.now(), resource, operation: `create ${resource}` }
  if (!(WRITABLE_FHIR_RESOURCES as readonly string[]).includes(resource)) {
    return respond(operationOutcome('error', 'not-supported', `${resource.slice(0, 40)} cannot be created over FHIR`), 405, ctx.requestId, { Allow: 'GET' })
  }
  const gate = await gateCaller(ctx, 'create')
  if ('response' in gate) return gate.response
  const { caller } = gate
  if (caller.kind !== 'partner' || !caller.partnerClientId) {
    await audit(ctx, caller, { outcome: 'denied', httpStatus: 403, errorCode: 'PARTNER_ONLY' })
    return respond(operationOutcome('error', 'forbidden', 'Only partner systems may create records over FHIR'), 403, ctx.requestId)
  }

  const contentType = req.headers.get('content-type') ?? ''
  if (!/application\/(fhir\+)?json/i.test(contentType)) {
    return respond(operationOutcome('error', 'not-supported', 'Content-Type must be application/fhir+json'), 415, ctx.requestId)
  }
  const text = await req.text()
  if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) {
    await audit(ctx, caller, { outcome: 'invalid', httpStatus: 413, errorCode: 'TOO_LARGE' })
    return respond(operationOutcome('error', 'too-costly', 'Request body is larger than 1 MB'), 413, ctx.requestId)
  }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    await audit(ctx, caller, { outcome: 'invalid', httpStatus: 400, errorCode: 'BAD_JSON' })
    return respond(operationOutcome('error', 'structure', 'Body is not valid JSON'), 400, ctx.requestId)
  }
  if ((body as { resourceType?: unknown })?.resourceType !== resource) {
    await audit(ctx, caller, { outcome: 'invalid', httpStatus: 400, errorCode: 'TYPE_MISMATCH' })
    return respond(operationOutcome('error', 'invalid', `Body must be a ${resource}`), 400, ctx.requestId)
  }

  const scope = { tenantId: caller.tenantId, partnerClientId: caller.partnerClientId, sourceSystem: `partner:${caller.partnerClientId}` }
  const outcome = resource === 'Patient' ? await importPatient(db(), scope, body) : await importEncounter(db(), scope, body)

  switch (outcome.kind) {
    case 'invalid':
      await audit(ctx, caller, { outcome: 'invalid', httpStatus: 422, errorCode: 'R4_VALIDATION' })
      return respond(validationOutcome(outcome.issues), 422, ctx.requestId)
    case 'unprocessable':
      await audit(ctx, caller, { outcome: 'invalid', httpStatus: 422, errorCode: 'UNRESOLVED_SUBJECT' })
      return respond(operationOutcome('error', 'processing', outcome.message), 422, ctx.requestId)
    case 'error':
      await audit(ctx, caller, { outcome: 'error', httpStatus: 500, errorCode: outcome.code })
      return respond(operationOutcome('error', 'exception', 'Import failed'), 500, ctx.requestId)
    case 'review':
      await audit(ctx, caller, { outcome: 'review', httpStatus: 202, errorCode: 'DUPLICATE_REVIEW', recordIds: outcome.recordId ? [outcome.recordId] : [] })
      return respond(
        operationOutcome('warning', 'duplicate', `Possible duplicate at this facility (${outcome.candidateCount} candidate(s)); queued for staff review. Nothing was created.`),
        202,
        ctx.requestId,
      )
    case 'created':
    case 'linked': {
      await audit(ctx, caller, { outcome: 'ok', httpStatus: outcome.kind === 'created' ? 201 : 200, recordIds: [outcome.localId] })
      return respond(outcome.resource, outcome.kind === 'created' ? 201 : 200, ctx.requestId, {
        Location: `${fhirBaseUrl(req)}/${resource}/${outcome.localId}`,
      })
    }
  }
}
